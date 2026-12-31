"use client"

/**
 * The "Lists" row of task detail — which lists a task belongs to, and the
 * search-and-chips editor for changing that.
 *
 * Extracted from TaskFieldEditors.tsx (AWTD-1002) for the reason
 * TaskDetailBoardStateRow and TaskDetailDescriptionRow were before it: that
 * file is budgeted by tests/rules/oversized-files-ratchet.test.ts, and the
 * "Waiting on" row it had to gain would have pushed it over. Rather than raise
 * the number, the largest self-contained block left there moved out — so the
 * file ends up smaller than it was before the feature, which is what the
 * ratchet is for.
 *
 * Self-contained by construction: the four helpers that serve only this row
 * (save, cancel, the suggestion filter and the per-list privacy icon) came with
 * it, so nothing about list editing is decided in two places. The editing STATE
 * still lives in useTaskDetailState and arrives as props, because task detail's
 * outside-click handling needs the same refs.
 */

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { listToggleRows } from "@/lib/core-rules/picker-rows"
import { getListImageUrl } from "@/lib/default-images"
import { isIterationList, isLabelList, isMilestoneList } from "@/lib/list-flavors"
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import { TaskFieldRow } from "./TaskFieldRow"
import { TaskDetailIdentifierRow } from "./TaskDetailIdentifierRow"
import { TaskDetailOccurrenceRow } from "./TaskDetailOccurrenceRow"
import { TaskDetailGoalsRow } from "./TaskDetailGoalsRow"
import { Globe, Users, X, Check, Hash, List as ListIcon, Tag, Milestone, CalendarRange } from "lucide-react"
import dynamic from "next/dynamic"
import { loadWhenOnline } from "@/lib/load-when-online"
import { useTranslations } from "@/lib/i18n/client"
import { TaskDetailEstimateRow } from "./TaskDetailEstimateRow"

// Loaded on demand: the row and its picker are not needed to paint the first screen.
// Offline the chunk may not be cached; the row then renders nothing until the connection is back,
// instead of crashing task detail (offline-round-trip e2e, AWTD-1417).
const TaskDetailExperimentRow = dynamic(
  () =>
    loadWhenOnline(() => import("./TaskDetailExperimentRow"))
      .then((m) => m.TaskDetailExperimentRow)
      .catch(() => () => null),
  { ssr: false },
)
import type { Task, TaskList } from "@/types/task"

interface TaskDetailListsRowProps {
  task: Task
  availableLists: TaskList[]
  onUpdate: (task: Task) => void
  readOnly?: boolean

  editingLists: boolean
  setEditingLists: (value: boolean) => void
  tempLists: TaskList[]
  setTempLists: (value: TaskList[]) => void
  listSearchTerm: string
  setListSearchTerm: (value: string) => void
  showListSuggestions: boolean
  setShowListSuggestions: (value: boolean) => void
  selectedSuggestionIndex: number
  listSearchRef: React.MutableRefObject<HTMLDivElement | null>
  listInputRef: React.MutableRefObject<HTMLInputElement | null>
}

export function TaskDetailListsRow({
  task,
  availableLists,
  onUpdate,
  readOnly,
  editingLists,
  setEditingLists,
  tempLists,
  setTempLists,
  listSearchTerm,
  setListSearchTerm,
  setShowListSuggestions,
  listSearchRef,
  listInputRef,
}: TaskDetailListsRowProps) {
  const { t } = useTranslations()

  const handleSaveLists = () => {
    onUpdate({ ...task, lists: tempLists })
    setEditingLists(false)
    setListSearchTerm('')
  }

  const handleCancelLists = () => {
    setTempLists(task.lists || [])
    setEditingLists(false)
    setListSearchTerm('')
  }

  const getListPrivacyIcon = (list: any, useWhiteColor = false) => {
    if (isMilestoneList(list)) {
      // A GitHub milestone (AWTD-1189). Its own glyph, not the label's tag: the
      // two are both chips but a milestone is a release and a label is a topic,
      // and they are never offered as destinations for the same reason.
      return <Milestone className={`w-3 h-3 ${useWhiteColor ? 'text-white' : ''}`} style={useWhiteColor ? undefined : { color: list.color || DEFAULT_LIST_COLOR }} />
    } else if (isIterationList(list)) {
      // A GitHub project iteration (AWTD-1230): a time box, so a date-range glyph.
      return <CalendarRange className={`w-3 h-3 ${useWhiteColor ? 'text-white' : ''}`} style={useWhiteColor ? undefined : { color: list.color || DEFAULT_LIST_COLOR }} />
    } else if (isLabelList(list)) {
      return <Tag className={`w-3 h-3 ${useWhiteColor ? 'text-white' : ''}`} style={useWhiteColor ? undefined : { color: list.color || DEFAULT_LIST_COLOR }} />
    } else if (list.privacy === 'PUBLIC') {
      return <Globe className={`w-3 h-3 ${useWhiteColor ? 'text-white' : ''}`} />
    } else if (list.privacy === 'SHARED') {
      return <Users className={`w-3 h-3 ${useWhiteColor ? 'text-white' : ''}`} />
    } else {
      // Private list - use hashtag with white color for solid badges, list color otherwise
      return <Hash className="w-3 h-3" style={{ color: useWhiteColor ? 'white' : (list.color || DEFAULT_LIST_COLOR) }} />
    }
  }

  return (
    <>
    <TaskFieldRow label={t('navigation.lists')} icon={<ListIcon className="w-4 h-4" />} align="start">
      {editingLists ? (
        <div className="space-y-3">
          {/* Search input with autocomplete */}
          <div className="relative" ref={listSearchRef}>
            <input
              ref={listInputRef}
              type="text"
              value={listSearchTerm}
              onChange={(e) => {
                setListSearchTerm(e.target.value)
                setShowListSuggestions(true)
              }}
              onFocus={() => setShowListSuggestions(true)}
              placeholder={t('tasks.detail.searchLists')}
              className="w-full px-3 py-2 border rounded-md bg-theme-input border-theme-input text-theme-primary placeholder:text-theme-placeholder"
            />

            {/* Every list, the task's own ticked; a tap files or unfiles (core's listPicks as toggles, ADEV-1188).
                In the flow, not over it, so Cancel and Save stay visible below. */}
            <div role="listbox" aria-multiselectable="true" className="mt-2 max-h-60 overflow-auto rounded-md border border-theme-surface" data-testid="list-toggles">
              {listToggleRows(tempLists.map((l) => l.id), availableLists, listSearchTerm).map((row) => (
                <button
                  key={row.id}
                  type="button"
                  role="option"
                  aria-selected={row.isSelected}
                  onClick={() => {
                    const list = availableLists.find((l) => l.id === row.id)
                    if (!list) return
                    setTempLists(row.isSelected ? tempLists.filter((l) => l.id !== row.id) : [...tempLists, list])
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-theme-hover"
                >
                  <img
                    src={getListImageUrl(availableLists.find((l) => l.id === row.id) ?? { id: row.id })}
                    alt=""
                    className="h-4 w-4 shrink-0 rounded-xs object-cover ring-1"
                    style={{ '--tw-ring-color': row.color } as React.CSSProperties}
                  />
                  <span className="flex-1 truncate text-theme-primary">{row.name}</span>
                  {row.isSelected && <Check className="h-4 w-4 shrink-0" style={{ color: row.color }} aria-hidden />}
                </button>
              ))}
            </div>
          </div>

          <div className="flex justify-end space-x-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleCancelLists}
            >
              <X className="w-4 h-4 mr-1" />
              {t('common.cancel')}
            </Button>
            <Button
              variant="default"
              size="sm"
              onClick={handleSaveLists}
            >
              <Check className="w-4 h-4 mr-1" />
              {t('common.save')}
            </Button>
          </div>
        </div>
      ) : (
        <div
          className={`flex flex-wrap gap-2 px-2 py-1 rounded ${!readOnly ? 'cursor-pointer theme-surface-hover' : ''}`}
          onClick={() => !readOnly && setEditingLists(true)}
        >
          {task.lists && task.lists.length > 0 ? (
            task.lists.filter(list => list != null).map((list) => (
              <Badge
                key={list.id}
                variant="secondary"
                className="flex items-center gap-1 text-white"
                style={{ backgroundColor: list.color }}
              >
                {getListPrivacyIcon(list, true)}
                {list.name}
              </Badge>
            ))
          ) : (
            <span className="theme-text-muted">{t('tasks.detail.noLists')}</span>
          )}
        </div>
      )}
    </TaskFieldRow>
    {/* TASK ID follows Lists: it exists because of a project list (AWTD-1017).
        Rendered here so TaskFieldEditors does not grow (size ratchet). */}
    <TaskDetailIdentifierRow task={task} availableLists={availableLists} />
    {/* The occurrence chain follows the task id, for the same reason the id
        follows Lists: rendered here so TaskFieldEditors does not grow (size
        ratchet). Renders nothing unless the task is in a spawn-mode series. */}
    <TaskDetailOccurrenceRow task={task} />
    {/* Goals the task serves (ADEV-276); nothing outside Project Mode. */}
    <TaskDetailGoalsRow task={task} readOnly={readOnly} />
    {/* Estimate button and card (ADEV-280); nothing outside Project Mode. */}
    <TaskDetailEstimateRow task={task} readOnly={readOnly} />
    {/* Experiment links and verification results (ADEV-282); nothing without goal signals. */}
    <TaskDetailExperimentRow task={task} readOnly={readOnly} />
    </>
  )
}
