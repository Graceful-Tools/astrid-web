"use client"

import React from "react"
import { useChatPaneCollapsed } from "@/hooks/task-manager/useChatPaneCollapsed"
import { useBoardFullScreen } from "@/hooks/task-manager/useBoardFullScreen"
import { ChatPaneToggleButton } from "./Sidebar/SidebarToggleButton"

interface DesktopChatPaneProps {
  /** Beside the board the pane is a fixed-width column, so the board's columns get the room. */
  boardMode: boolean
  /** A task or settings detail is open over the pane. */
  dimmed: boolean
  onDismissOverlay: () => void
  children: React.ReactNode
}

/**
 * The messages column on the right of the 2- and 3-column layouts, with the
 * sidebar's hide/show icon mirrored onto it (AWTD-1178). Hidden, it is a slim
 * rail holding only "Show messages" and the chat is unmounted.
 *
 * It hides in the list layout too (ADEV-966: iPad had no way to). A task's details float
 * over the list, kept on screen by useTaskPanePositionMeasure (AWTD-1205), so they do not
 * need this column to open in.
 */
export function DesktopChatPane({ boardMode, dimmed, onDismissOverlay, children }: DesktopChatPaneProps) {
  const [collapsed, toggleCollapsed] = useChatPaneCollapsed()
  const [fullScreen] = useBoardFullScreen()
  // Full screen drops the pane beside a board (ADEV-1009); the header's control brings it back.
  const hidden = collapsed || (fullScreen && boardMode)

  if (hidden) {
    // Zero width: the list header carries the icon that reopens it (ADEV-487).
    return <div className="order-last w-0 shrink-0" data-testid="chat-pane-rail" />
  }

  return (
    <div
      className={`order-last h-full border-l theme-border relative flex flex-col ${boardMode ? 'flex-none w-80' : 'flex-1 min-w-pane-min'} ${dimmed ? 'pointer-events-none' : ''}`}
      data-testid="chat-pane"
    >
      {dimmed && (
        <div
          className="absolute inset-0 bg-white/50 dark:bg-black/40 z-10 transition-opacity duration-medium pointer-events-auto cursor-pointer"
          onClick={onDismissOverlay}
          data-testid="chat-pane-dimmer"
        />
      )}
      <div className="px-3 pt-3 flex items-center shrink-0">
        <ChatPaneToggleButton collapsed={false} onToggle={toggleCollapsed} />
      </div>
      <div className="flex-1 min-h-0">{children}</div>
    </div>
  )
}
