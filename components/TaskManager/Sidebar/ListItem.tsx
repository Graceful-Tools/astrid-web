"use client"

import React from "react"
import { Button } from "@/components/ui/button"
import { Globe, Users } from "lucide-react"
import { Pill } from "@/components/ui/pill"
import { SidebarIconColumn, SidebarCountSlot, SidebarTrailingIconSlot, SIDEBAR_ROW_PADDING } from "./SidebarIconColumn"
import { getListImageUrl, getConsistentDefaultImage, isDefaultListImageUrl } from "@/lib/default-images"
import { getAllListMembers } from "@/lib/list-member-utils"
import { PROJECT_BOARD_LIST_DRAG_TYPE } from "@/lib/project-board-list-drag"
import type { TaskList } from "@/types/task"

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
        className={`relative w-full justify-start overflow-visible ${SIDEBAR_ROW_PADDING} ${
          isMobile ? 'mobile-list-item text-left' : ''
        } ${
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
            <SidebarIconColumn>
              {/* A stored default icon (lists made on web) draws like no image at all (lists made on
               *  iOS), so the same default picture never shows two shapes (ADEV-1247). */}
              {(list.imageUrl || list.coverImageUrl) && !isDefaultListImageUrl(list.imageUrl || list.coverImageUrl) ? (
                <img
                  src={getListImageUrl(list)}
                  alt=""
                  className="w-5 h-5 rounded-full object-cover shrink-0"
                  onError={(e) => {
                    const target = e.currentTarget as HTMLImageElement
                    const defaultImage = getConsistentDefaultImage(list.id).filename
                    if (target.src !== defaultImage) {
                      target.src = defaultImage
                    }
                  }}
                />
              ) : (
                // The apps draw the default list picture here, never a dot: 12 on iOS (ListImageView,
                // ADEV-1116), 16 on the Mac (MacListIcon, ADEV-1158).
                <img src={getListImageUrl(list)} alt="" className={`${isMobile ? 'w-3 h-3' : 'w-4 h-4'} rounded-xs object-cover shrink-0`} />
              )}
            </SidebarIconColumn>
            <span className="truncate text-left w-full text-theme-primary">{list.name}</span>
          </div>
          <div className="flex items-center space-x-2 shrink-0">
            {/* Privacy/sharing indicator - positioned to the right of the list name */}
            {/* The phone and tablet app marks a shared list with nothing (ADEV-1112 item 6); a public
             *  list keeps its globe, which the app does show. */}
            {(privacy === 'PUBLIC' || (hasAdditionalMembers && !isMobile)) && (
              <SidebarTrailingIconSlot>
                {privacy === 'PUBLIC' ? (
                  <Globe className="w-4 h-4 text-brand" />
                ) : (
                  <Users className="w-4 h-4 text-success" />
                )}
              </SidebarTrailingIconSlot>
            )}
            <SidebarCountSlot><Pill>{taskCount}</Pill></SidebarCountSlot>
          </div>
        </div>
      </Button>
      {isDropTarget && (
        <span className="pointer-events-none absolute inset-y-1 left-0 w-1 rounded-full bg-brand shadow-[0_0_12px_rgba(var(--astrid-accent),0.7)]" />
      )}
    </div>
  )
}
