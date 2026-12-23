"use client"

/**
 * The DESCRIPTION row in task details.
 *
 * Lifted verbatim out of `TaskFieldEditors` when the board-state row was added
 * (task 5221e43f): `tests/rules/oversized-files-ratchet.test.ts` budgets that
 * file and says, in as many words, to take the next piece out rather than raise
 * the number. This was the largest self-contained row left in it.
 *
 * Presentation only — the save and cancel handlers stay with the state they
 * mutate and arrive as props, so nothing about WHEN a description is written
 * moved with the markup.
 */
import { useMemo, useState } from "react"
import { Maximize2, Table2 } from "lucide-react"
import { TaskDescriptionReader } from "./TaskDescriptionReader"
import { DecisionGridEditor } from "./DecisionGridEditor"
import { editableDecision } from "@/lib/decision-grid"
import type { DescriptionReaderEntry } from "@/lib/description-reader"
import { useTranslations } from "@/lib/i18n/client"
import { SIZE_CLASS_REGULAR_MIN_WIDTH } from "@/lib/design/layout-tokens"
import { useTradeoffGridViewer } from "@/components/shared/TradeoffGridViewer"
import { renderMarkdownWithLinks } from "@/lib/markdown"
import { ratingLabels } from "@/lib/comment-formats"
import { useIdentifierLinkContext } from "@/hooks/use-identifier-link-context"
import type { Task } from "@/types/task"

interface TaskDetailDescriptionRowProps {
  task: Task
  readOnly: boolean
  editingDescription: boolean
  setEditingDescription: (value: boolean) => void
  tempDescription: string
  setTempDescription: (value: string) => void
  descriptionRef: React.RefObject<HTMLDivElement | null>
  descriptionTextareaRef: React.RefObject<HTMLTextAreaElement | null>
  /** Called with the text when the full-screen reader saves; bare for the inline editor. */
  handleSaveDescription: (text?: string) => void
  handleCancelDescription: () => void
}

/** Compact size class = the mobile layout (core's `layout.size-class-regular-min-width`, ADEV-1021). */
const isNarrowViewport = () =>
  typeof window !== 'undefined' && window.matchMedia?.(`(max-width: ${SIZE_CLASS_REGULAR_MIN_WIDTH - 1}px)`).matches === true

export function TaskDetailDescriptionRow({
  task,
  readOnly,
  editingDescription,
  setEditingDescription,
  tempDescription,
  setTempDescription,
  descriptionRef,
  descriptionTextareaRef,
  handleSaveDescription,
  handleCancelDescription,
}: TaskDetailDescriptionRowProps) {
  const { t } = useTranslations()
  const [reader, setReader] = useState<DescriptionReaderEntry | null>(null)
  const openInline = () => !readOnly && setEditingDescription(true)
  const handleTap = () => {
    if (readOnly) return
    if (isNarrowViewport()) setReader('write')
    else openInline()
  }
  const gridViewer = useTradeoffGridViewer()
  // A decision task's grid gets its own editor (ADEV-188), for whoever may edit the description.
  const [gridEditorOpen, setGridEditorOpen] = useState(false)
  const canEditGrid = useMemo(() => !readOnly && editableDecision(task.description || '') !== null, [readOnly, task.description])
  const identifiers = useIdentifierLinkContext((task.lists ?? []).map(list => list.id))

  return (
    // Full width with no icon column, a divider above and under, as iOS (ADEV-837 D3).
    <section aria-label={t('tasks.taskDescription')} className="task-detail-description" data-testid="task-detail-description">
      {editingDescription ? (
        <div ref={descriptionRef}>
          <textarea
            ref={descriptionTextareaRef}
            value={tempDescription}
            onChange={(e) => setTempDescription(e.target.value)}
            placeholder={t('tasks.placeholder.description')}
            className="w-full theme-comment-bg theme-border border theme-text-primary rounded-lg px-3 py-2 resize-none focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-transparent text-base min-h-20 overflow-hidden"
            autoComplete="off"
            spellCheck={true}
            autoCapitalize="sentences"
            inputMode="text"
            enterKeyHint="done"
            onTouchStart={(e) => {
              // Track focus time for mobile keyboard protection
              const target = e.target as HTMLTextAreaElement
              ;(window as any)._lastFocusTime = Date.now()
              target.focus()
            }}
            onClick={(e) => {
              // Ensure click also triggers focus
              const target = e.target as HTMLTextAreaElement
              ;(window as any)._lastFocusTime = Date.now()
              target.focus()
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                if (e.shiftKey || e.metaKey || e.ctrlKey) {
                  // Shift+Enter, Cmd/Ctrl + Enter: Add line break (default textarea behavior)
                  return
                } else {
                  // Plain Enter: Save description
                  e.preventDefault()
                  handleSaveDescription()
                }
              } else if (e.key === 'Escape') {
                handleCancelDescription()
              }
            }}
          />
          <div className="text-xs theme-text-muted mt-1">
            {t('tasks.detail.descriptionKeysHint')}
          </div>
        </div>
      ) : (
        <div
          className={`px-3 py-2 rounded border border-transparent flex items-start min-h-0! ${!readOnly ? 'cursor-pointer theme-surface-hover hover:theme-border' : ''}`}
          onClick={handleTap}
        >
          {task.description ? (
            <div
              // min-w-0: this is a flex child; without it the intrinsic width of
              // a code block stretches the row past the panel instead of letting
              // `.prose pre` scroll horizontally (task 61a21152). overflow-wrap
              // breaks a URL or other run with no spaces, like the title does
              // (AWTD2-176).
              className="prose prose-sm max-w-none theme-text-primary min-w-0 flex-1 wrap-break-word wrap-anywhere"
              onClick={gridViewer.onClick}
              onKeyDown={gridViewer.onKeyDown}
              dangerouslySetInnerHTML={{
                __html: renderMarkdownWithLinks(task.description, { codeClass: 'theme-bg-tertiary px-1 rounded text-sm', identifiers, ratingLabels: ratingLabels(t) })
              }}
            />
          ) : (
            <span className="theme-text-muted italic">{t('tasks.detail.clickToAddDescription')}</span>
          )}
          <button
            type="button"
            aria-label={t('tasks.detail.expandDescription')}
            className="md:hidden ml-2 shrink-0 theme-text-muted"
            onClick={(e) => {
              e.stopPropagation()
              setReader('expand')
            }}
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>
      )}
      {canEditGrid && !editingDescription && (
        <button
          type="button"
          className="mt-1 ml-3 inline-flex items-center gap-1 text-xs text-brand"
          data-testid="decision-grid-edit"
          onClick={() => setGridEditorOpen(true)}
        >
          <Table2 className="w-3.5 h-3.5" aria-hidden="true" />
          {t('tasks.decisionGridEditor.edit')}
        </button>
      )}
      {canEditGrid && gridEditorOpen && (
        <DecisionGridEditor
          open
          description={task.description || ''}
          onClose={() => setGridEditorOpen(false)}
          onSave={text => handleSaveDescription(text)}
        />
      )}
      {reader && (
        <TaskDescriptionReader
          description={task.description || ''}
          readOnly={readOnly}
          entry={reader}
          onSave={handleSaveDescription}
          onClose={() => setReader(null)}
        />
      )}
      {gridViewer.dialog}
    </section>
  )
}
