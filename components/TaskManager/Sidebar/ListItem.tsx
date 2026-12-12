"use client"

import React from "react"
import { Button } from "@/components/ui/button"
import { Pill } from "@/components/ui/pill"
import { Globe, Users, Settings } from "lucide-react"
import { getListImageUrl, getConsistentDefaultImage } from "@/lib/default-images"
import { getAllListMembers } from "@/lib/list-member-utils"
import { PROJECT_BOARD_LIST_DRAG_TYPE } from "@/lib/project-board-list-drag"
import type { TaskList } from "@/types/task"

/**
 * The sidebar's icon column: as wide as the brand header's 28 px logo, so every row's
 * dot sits under the logo and every name starts under the wordmark (iOS
 * `SidebarBrandHeader.logoSize`, AITD-502; ADEV-836 S1/S5).
 */
export function SidebarIconColumn({ children }: { children: React.ReactNode }) {
  return (
    <span data-sidebar-icon-column="true" className="w-7 shrink-0 flex items-center justify-center">
      {children}
    </span>
  )
}

interface ListItemProps {
  list: TaskList
  selectedListId: string
  isMobile: boolean
  taskCount: number
  onClick: (listId: string) => void
  onTaskDrop?: (shiftKey: boolean) => void
  onTaskDragEnter?: (shiftKey: boolean) => void
  onTaskDragLeave?: () => void
  onTaskDragOver?: (shiftKey: boolean, listId: string) => void
  onSettingsClick?: (listId: string) => void
  droppable?: boolean
  isDragActive?: boolean
  isDropTarget?: boolean
  dropMode?: 'move' | 'add'
  /** Draggable onto a project board as a new row (AWTD-1660). */
  listDraggable?: boolean
}

export function ListItem({
  list,
  selectedListId,
  isMobile,
  taskCount,
  onClick,
  onTaskDrop,
  onTaskDragEnter,
  onTaskDragLeave,
  onTaskDragOver,
  onSettingsClick,
  droppable = false,
  isDragActive = false,
  isDropTarget = false,
  dropMode = 'move',
  listDraggable = false
}: ListItemProps) {
  const privacy = list.privacy

  // Determine if list has additional members (shared) using consolidated utility
  const allMembers = getAllListMembers(list)
  const hasAdditionalMembers = allMembers.length > 1 // More than just the owner

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    if (!droppable || !isDragActive) return
    event.preventDefault()
    onTaskDragEnter?.(event.shiftKey)
  }

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!droppable || !isDragActive) return
    event.preventDefault()
    event.dataTransfer.dropEffect = event.shiftKey ? 'copy' : 'move'
    onTaskDragOver?.(event.shiftKey, list.id)
  }

  const handleDragLeave = () => {
    if (!droppable || !isDragActive) return
    onTaskDragLeave?.()
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!droppable || !isDragActive) return
    event.preventDefault()
    onTaskDrop?.(event.shiftKey)
    onTaskDragLeave?.()
  }

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      draggable={listDraggable || undefined}
      onDragStart={listDraggable ? (event) => {
        event.dataTransfer.effectAllowed = 'copy'
        event.dataTransfer.setData(PROJECT_BOARD_LIST_DRAG_TYPE, list.id)
      } : undefined}
      className="relative"
      aria-dropeffect={droppable && isDragActive ? (dropMode === 'add' ? 'copy' : 'move') : undefined}
    >
      <Button
        variant="ghost"
        className={`relative w-full justify-start overflow-visible ${
          isMobile ? 'mobile-list-item text-left' : ''
        } ${
          // The name is primary and keeps its weight; only the fill marks the selection (ADEV-836 S2).
          selectedListId === list.id
          ? "bg-theme-selected"
          : "hover:theme-bg-hover"
        } ${
          isDropTarget
            ? "ring-2 ring-brand ring-offset-2 ring-offset-transparent bg-brand/15"
            : ""
        } ${droppable && isDragActive ? "transition-colors duration-fast" : ""}`}
        onMouseDown={(event) => {
          if (droppable && isDragActive) {
            event.preventDefault()
          }
        }}
        onClick={(event) => {
          if (droppable && isDragActive) {
            event.preventDefault()
            return
          }
          onClick(list.id)
        }}
        aria-describedby={isDropTarget ? `${list.id}-drop-indicator` : undefined}
      >
        <div className="flex items-center justify-between w-full">
          <div className="flex items-center space-x-2 min-w-0 flex-1 overflow-hidden">
            {/* A 12 px picture centred in the brand logo's column, as iOS's ListRowView (ADEV-836 S1). */}
            <SidebarIconColumn>
              <img
                src={getListImageUrl(list)}
                alt={list.name}
                className="w-3 h-3 rounded-full object-cover"
                onError={(e) => {
                  const target = e.currentTarget as HTMLImageElement
                  const defaultImage = getConsistentDefaultImage(list.id).filename
                  if (target.src !== defaultImage) {
                    target.src = defaultImage
                  }
                }}
              />
            </SidebarIconColumn>
            <span className="truncate text-left w-full text-theme-primary">{list.name}</span>
          </div>
          <div className="flex items-center space-x-2 shrink-0">
            {/* Privacy/sharing indicator - positioned to the right of the list name */}
            {(privacy === 'PUBLIC' || hasAdditionalMembers) && (
              <div>
                {privacy === 'PUBLIC' ? (
                  <Globe className="w-3 h-3 text-brand" />
                ) : hasAdditionalMembers ? (
                  <Users className="w-3 h-3 text-success" />
                ) : null}
              </div>
            )}
            <Pill>{taskCount}</Pill>
            {isMobile && onSettingsClick && (
              <div
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation()
                  onSettingsClick(list.id)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.stopPropagation(); onSettingsClick(list.id) }
                }}
                className="p-1 rounded hover:bg-white/20 transition-colors cursor-pointer"
                aria-label={`Settings for ${list.name}`}
              >
                <Settings className="w-3.5 h-3.5" />
              </div>
            )}
          </div>
        </div>
      </Button>
      {isDropTarget && (
        <span className="pointer-events-none absolute inset-y-1 left-0 w-1 rounded-full bg-brand shadow-[0_0_12px_rgba(var(--astrid-accent),0.7)]" />
      )}
    </div>
  )
}
