"use client"

import React, { lazy, Suspense, useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { ChevronDown, KanbanSquare, ListChecks, MessageCircle } from "lucide-react"
import { getHeaderViewToggle, nextHeaderSegment, type HeaderToggleSegment } from "@/lib/header-view-toggle"
import { useTranslations } from "@/lib/i18n/client"

interface TaskViewToggleProps {
  isOneColumn: boolean
  hasProjectBoard: boolean
  chatAvailable: boolean
  activeView: 'list' | 'settings' | 'search'
  isSearching: boolean
  activePanel: 'tasks' | 'chat'
  taskViewMode: 'list' | 'board'
  onTaskViewModeChange?: (mode: 'list' | 'board') => void
  onToggleActivePanel?: (panel: 'tasks' | 'chat') => void
  /**
   * Responsive visibility for the segment labels. Defaults to the header's
   * viewport-based rule (`hidden sm:inline`). The 3-column list-header places
   * the toggle in a narrower content column, so it overrides this to collapse
   * to icon-only below a wider viewport breakpoint (e.g. `min-[1300px]:inline`).
   */
  labelClassName?: string
  /** Smaller segments, for the 3-column list header where the list's name needs the width (AWTD-1155). */
  compact?: boolean
}

// The menu loads on demand (bundle budget); the trigger doubles as the Suspense fallback, so nothing shifts.
const loadViewPickerMenu = () => import("./ViewPickerMenu")
const ViewPickerMenu = lazy(loadViewPickerMenu)
// Start the download now, so a click on the trigger never lands on the placeholder.
if (typeof window !== 'undefined') void loadViewPickerMenu()

const segmentMeta: Record<HeaderToggleSegment, { labelKey: string; showKey: string; Icon: typeof ListChecks }> = {
  list: { labelKey: 'lists.list', showKey: 'viewRotator.showList', Icon: ListChecks },
  board: { labelKey: 'viewRotator.board', showKey: 'viewRotator.showBoard', Icon: KanbanSquare },
  messages: { labelKey: 'viewRotator.messages', showKey: 'viewRotator.showMessages', Icon: MessageCircle },
}

const COARSE = '(pointer: coarse)'

const isCoarseNow = () => typeof window !== 'undefined' && !!window.matchMedia?.(COARSE)?.matches

function subscribeCoarse(notify: () => void) {
  const mql = typeof window !== 'undefined' ? window.matchMedia?.(COARSE) : undefined
  mql?.addEventListener?.('change', notify)
  return () => mql?.removeEventListener?.('change', notify)
}

export function TaskViewToggle({
  isOneColumn,
  hasProjectBoard,
  chatAvailable,
  activeView,
  isSearching,
  activePanel,
  taskViewMode,
  onTaskViewModeChange,
  onToggleActivePanel,
  labelClassName = 'hidden sm:inline',
  compact = false,
}: TaskViewToggleProps) {
  const { t } = useTranslations()
  const isTouch = useSyncExternalStore(subscribeCoarse, isCoarseNow, () => false)
  const headerToggle = getHeaderViewToggle({
    isOneColumn,
    hasProjectBoard,
    chatAvailable,
    activeView,
    isSearching,
  })

  const isSegmentActive = (segment: HeaderToggleSegment): boolean => {
    if (segment === 'messages') return activePanel === 'chat'
    if (activePanel === 'chat') return false
    return segment === taskViewMode
  }

  const handleSegmentClick = (segment: HeaderToggleSegment) => {
    if (segment === 'messages') {
      onToggleActivePanel?.('chat')
      return
    }
    // Switching to list/board implies leaving the chat panel.
    if (activePanel === 'chat') onToggleActivePanel?.('tasks')
    if (segment === 'list' && taskViewMode !== 'list') onTaskViewModeChange?.('list')
    if (segment === 'board' && taskViewMode !== 'board') onTaskViewModeChange?.('board')
  }

  if (headerToggle.segments.length === 0) return null

  // The iPhone's view rotator: a single icon showing the view the next tap
  // opens, stepping list → messages → board (AWTD-1183). A touch screen of any
  // width draws it (ADEV-850, audit B13: the iPad's rotator).
  const renderRotator = (className?: string) => {
    const current = headerToggle.segments.find(isSegmentActive) ?? 'list'
    const next = nextHeaderSegment(headerToggle.segments, current)
    const { Icon, showKey } = segmentMeta[next]
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => handleSegmentClick(next)}
        className={cn('p-2 min-w-hit-target min-h-hit-target', className)}
        aria-label={t(showKey)}
        title={t(showKey)}
        data-testid="header-view-rotator"
        data-current={current}
        data-next={next}
      >
        <Icon className="w-5 h-5" aria-hidden="true" />
      </Button>
    )
  }

  // One column: the rotator alone.
  if (headerToggle.unified) return renderRotator()

  // Wider layouts: the labelled List/Board control on a pointer desktop (the
  // Mac's picker), the rotator on touch (ADEV-850, B13). Skip when there is no
  // board (single segment isn't a toggle).
  if (headerToggle.segments.length < 2) return null

  if (isTouch) return renderRotator()

  // The pointer desktop's picker is a dropdown: the current view and a chevron,
  // opening List / Board / Messages (ADEV-928, as on iOS). It was a row of segments.
  const currentSegment = headerToggle.segments.find(isSegmentActive) ?? 'list'
  const { Icon: CurrentIcon, labelKey: currentLabelKey } = segmentMeta[currentSegment]
  const currentLabel = t(currentLabelKey)
  const trigger = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className={cn('rounded-md border theme-border theme-bg-secondary', compact ? 'h-7 gap-1 px-1.5' : 'h-8 gap-1.5 px-2.5')}
      title={currentLabel}
      data-testid="header-list-board-toggle"
      data-current={currentSegment}
    >
      <CurrentIcon className="h-4 w-4" aria-hidden="true" />
      <span className={labelClassName}>{currentLabel}</span>
      <ChevronDown className="h-3 w-3" aria-hidden="true" />
    </Button>
  )
  return (
    <Suspense fallback={trigger}>
      <ViewPickerMenu
        trigger={trigger}
        current={currentSegment}
        items={headerToggle.segments.map((segment) => ({ segment, label: t(segmentMeta[segment].labelKey), Icon: segmentMeta[segment].Icon }))}
        onSelect={(value) => handleSegmentClick(value as HeaderToggleSegment)}
      />
    </Suspense>
  )
}
