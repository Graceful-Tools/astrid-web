import { useEffect, useCallback, useState } from "react"
import type { Task } from "@/types/task"

export interface KeyboardShortcutHandlers {
  // Navigation
  onSelectNextTask: () => void
  onSelectPreviousTask: () => void
  /** Shift+arrow grows the selection a task at a time (ADEV-705). */
  onExtendSelection?: (direction: 'up' | 'down') => void
  /** Escape returns several selected tasks to one; true when it did, so the key is taken. */
  onClearSelection?: () => boolean
  onToggleTaskPanel: () => void
  onCycleListFilters: () => void
  onJumpToDate: () => void

  // Task actions
  onNewTask: () => void
  onCompleteTask: () => void
  onDeleteTask: () => void
  onPostponeTask: () => void
  onRemoveDueDate: () => void
  onSetPriority: (priority: 0 | 1 | 2 | 3) => void
  onMakeDueDateEarlier: () => void
  onMakeDueDateLater: () => void

  // Task editing
  onEditTaskLists: () => void
  onEditTaskTitle: () => void
  onEditTaskDescription: () => void
  onAddTaskComment: () => void
  onAssignToNoOne: () => void
  /** Move the selected task one level OUT of its parent. */
  onOutdentTask: () => void
  /** Nest the selected task under its previous sibling. */
  onIndentTask: () => void

  // UI
  onShowHotkeyMenu: () => void
  onShowCommandPalette: () => void
}

interface UseKeyboardShortcutsProps {
  handlers: KeyboardShortcutHandlers
  selectedTask?: Task | null
  isEnabled?: boolean
  isInputFocused?: boolean
}

export const KEYBOARD_SHORTCUTS = [
  { key: "n", description: "New task", action: "onNewTask" },
  { key: "x", description: "Complete selected task", action: "onCompleteTask" },
  { key: "←", description: "Make due date one day earlier", action: "onMakeDueDateEarlier" },
  { key: "→", description: "Make due date one day later", action: "onMakeDueDateLater" },
  { key: "d", description: "Jump to 'Date'", action: "onJumpToDate" },
  { key: "p", description: "Postpone task by one week", action: "onPostponeTask" },
  { key: "v", description: "Remove task due date", action: "onRemoveDueDate" },
  { key: "i", description: "Edit task lists", action: "onEditTaskLists" },
  { key: "t", description: "Edit task title", action: "onEditTaskTitle" },
  { key: "s", description: "Edit task description", action: "onEditTaskDescription" },
  { key: "c", description: "Add a new task comment", action: "onAddTaskComment" },
  { key: "e", description: "Assign task to 'No One'", action: "onAssignToNoOne" },
  { key: "0", description: "Set priority to ○ (None)", action: "onSetPriority", param: 0 },
  { key: "1", description: "Set priority to ! (Low)", action: "onSetPriority", param: 1 },
  { key: "2", description: "Set priority to !! (Medium)", action: "onSetPriority", param: 2 },
  { key: "3", description: "Set priority to !!! (High)", action: "onSetPriority", param: 3 },
  { key: "Delete", description: "Delete selected task", action: "onDeleteTask" },
  { key: "Backspace", description: "Delete selected task (alternative)", action: "onDeleteTask" },
  { key: "o", description: "Open/close task edit panel", action: "onToggleTaskPanel" },
  { key: "l", description: "Cycle through list filters/tags", action: "onCycleListFilters" },
  { key: "k", description: "Select previous task", action: "onSelectPreviousTask" },
  { key: "j", description: "Select next task", action: "onSelectNextTask" },
  { key: "↑", description: "Select previous task", action: "onSelectPreviousTask" },
  { key: "↓", description: "Select next task", action: "onSelectNextTask" },
  { key: "[", description: "Move task out of its parent", action: "onOutdentTask" },
  { key: "]", description: "Nest task under the task above", action: "onIndentTask" },
  { key: "?", description: "Show hotkey listing", action: "onShowHotkeyMenu" },
] as const

/**
 * The locale key for each row's description, by the row's `key`.
 *
 * Beside the table rather than in it: the rows are a contract other clients read
 * (scripts/export-contract-fixtures.ts parses their exact shape), and
 * `description` stays as the English the fixture and the tests carry. The UI
 * shows these instead. The type makes a new row without a key a compile error.
 */
export const KEYBOARD_SHORTCUT_DESCRIPTION_KEYS: Record<(typeof KEYBOARD_SHORTCUTS)[number]["key"], string> = {
  "n": "tasks.newTask",
  "x": "keyboardShortcuts.shortcuts.completeTask",
  "←": "keyboardShortcuts.shortcuts.dueEarlier",
  "→": "keyboardShortcuts.shortcuts.dueLater",
  "d": "keyboardShortcuts.shortcuts.jumpToDate",
  "p": "keyboardShortcuts.shortcuts.postpone",
  "v": "keyboardShortcuts.shortcuts.removeDueDate",
  "i": "keyboardShortcuts.shortcuts.editLists",
  "t": "keyboardShortcuts.shortcuts.editTitle",
  "s": "keyboardShortcuts.shortcuts.editDescription",
  "c": "keyboardShortcuts.shortcuts.addComment",
  "e": "keyboardShortcuts.shortcuts.assignNoOne",
  "0": "keyboardShortcuts.shortcuts.priorityNone",
  "1": "keyboardShortcuts.shortcuts.priorityLow",
  "2": "keyboardShortcuts.shortcuts.priorityMedium",
  "3": "keyboardShortcuts.shortcuts.priorityHigh",
  "Delete": "keyboardShortcuts.shortcuts.deleteTask",
  "Backspace": "keyboardShortcuts.shortcuts.deleteTaskAlt",
  "o": "keyboardShortcuts.shortcuts.togglePanel",
  "l": "keyboardShortcuts.shortcuts.cycleFilters",
  "k": "keyboardShortcuts.shortcuts.selectPrevious",
  "j": "keyboardShortcuts.shortcuts.selectNext",
  "↑": "keyboardShortcuts.shortcuts.selectPrevious",
  "↓": "keyboardShortcuts.shortcuts.selectNext",
  "[": "keyboardShortcuts.shortcuts.outdent",
  "]": "keyboardShortcuts.shortcuts.indent",
  "?": "keyboardShortcuts.shortcuts.showHotkeys",
}

export function useKeyboardShortcuts({
  handlers,
  selectedTask,
  isEnabled = true,
  isInputFocused = false
}: UseKeyboardShortcutsProps) {
  const [showHotkeyMenu, setShowHotkeyMenu] = useState(false)

  const handleKeyDown = useCallback((event: KeyboardEvent) => {
    const key = event.key
    const isCtrlPressed = event.ctrlKey || event.metaKey

    // Cmd-K opens the command palette globally (except when in the palette itself)
    if ((isCtrlPressed || event.metaKey) && key.toLowerCase() === 'k') {
      // Don't open if already in command palette
      const activeElement = document.activeElement as HTMLElement | null
      const inCommandPalette = activeElement?.closest('[role="dialog"][aria-label*="Command"]')
      if (!inCommandPalette) {
        event.preventDefault()
        handlers.onShowCommandPalette()
        return
      }
    }

    // Don't handle shortcuts if disabled or if user is typing in an input
    if (!isEnabled || isInputFocused) return

    // Don't handle shortcuts if user is typing in an input/textarea/contenteditable,
    // or if focus is inside an open modal/dialog — otherwise keys like "d" or "n"
    // pressed while interacting with a modal (even on a focused Button) would fire
    // the global shortcut and navigate away from the user's current context.
    const activeElement = document.activeElement as HTMLElement | null
    if (
      activeElement?.tagName === 'INPUT' ||
      activeElement?.tagName === 'TEXTAREA' ||
      activeElement?.getAttribute('contenteditable') === 'true' ||
      activeElement?.closest('[role="dialog"]')
    ) {
      return
    }

    const isArrowKey = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)

    // Ignore Ctrl/Cmd combos (except arrows) so browser/OS shortcuts pass through.
    if (isCtrlPressed && !isArrowKey) {
      return
    }

    // Shift blocks letters (Shift+N etc. pass through) and named keys like Delete. A shifted
    // printable symbol is matched on event.key, the character actually typed — "?" is
    // Shift+/ on a US layout, so blocking every shifted key made the hotkey menu
    // unreachable (AWTD-1349).
    const isShiftedPrintableSymbol = key.length === 1 && !/^[a-z]$/i.test(key)
    if (event.shiftKey && !isArrowKey && !isShiftedPrintableSymbol) {
      return
    }

    switch (key) {
      case 'n':
        event.preventDefault()
        handlers.onNewTask()
        break

      case 'x':
        if (selectedTask) {
          event.preventDefault()
          handlers.onCompleteTask()
        }
        break

      // Bracket convention for nesting. The arrows are already due-date-earlier/later,
      // so they were never available for this.
      case '[':
        if (selectedTask) {
          event.preventDefault()
          handlers.onOutdentTask()
        }
        break

      case ']':
        if (selectedTask) {
          event.preventDefault()
          handlers.onIndentTask()
        }
        break

      case 'ArrowLeft':
        if (selectedTask) {
          event.preventDefault()
          handlers.onMakeDueDateEarlier()
        }
        break

      case 'ArrowRight':
        if (selectedTask) {
          event.preventDefault()
          handlers.onMakeDueDateLater()
        }
        break

      case 'd':
        event.preventDefault()
        handlers.onJumpToDate()
        break

      case 'p':
        if (selectedTask) {
          event.preventDefault()
          handlers.onPostponeTask()
        }
        break

      case 'v':
        if (selectedTask) {
          event.preventDefault()
          handlers.onRemoveDueDate()
        }
        break

      case 'i':
        if (selectedTask) {
          event.preventDefault()
          handlers.onEditTaskLists()
        }
        break

      case 't':
        if (selectedTask) {
          event.preventDefault()
          handlers.onEditTaskTitle()
        }
        break

      case 's':
        if (selectedTask) {
          event.preventDefault()
          handlers.onEditTaskDescription()
        }
        break

      case 'c':
        if (selectedTask) {
          event.preventDefault()
          handlers.onAddTaskComment()
        }
        break

      case 'e':
        if (selectedTask) {
          event.preventDefault()
          handlers.onAssignToNoOne()
        }
        break

      case '0':
        if (selectedTask) {
          event.preventDefault()
          handlers.onSetPriority(0)
        }
        break

      case '1':
        if (selectedTask) {
          event.preventDefault()
          handlers.onSetPriority(1)
        }
        break

      case '2':
        if (selectedTask) {
          event.preventDefault()
          handlers.onSetPriority(2)
        }
        break

      case '3':
        if (selectedTask) {
          event.preventDefault()
          handlers.onSetPriority(3)
        }
        break

      case 'Delete':
      case 'Backspace':
        if (selectedTask) {
          event.preventDefault()
          handlers.onDeleteTask()
        }
        break

      case 'o':
        event.preventDefault()
        handlers.onToggleTaskPanel()
        break

      case 'l':
        event.preventDefault()
        handlers.onCycleListFilters()
        break

      case 'k':
      case 'ArrowUp':
        event.preventDefault()
        if (key === 'ArrowUp' && event.shiftKey && handlers.onExtendSelection) handlers.onExtendSelection('up')
        else handlers.onSelectPreviousTask()
        break

      case 'j':
      case 'ArrowDown':
        event.preventDefault()
        if (key === 'ArrowDown' && event.shiftKey && handlers.onExtendSelection) handlers.onExtendSelection('down')
        else handlers.onSelectNextTask()
        break

      case 'Escape':
        if (handlers.onClearSelection?.()) event.preventDefault()
        break

      case '?':
        event.preventDefault()
        setShowHotkeyMenu(true)
        handlers.onShowHotkeyMenu()
        break
    }
  }, [handlers, selectedTask, isEnabled, isInputFocused])

  useEffect(() => {
    if (isEnabled) {
      document.addEventListener('keydown', handleKeyDown)
      return () => {
        document.removeEventListener('keydown', handleKeyDown)
      }
    }
  }, [handleKeyDown, isEnabled])

  return {
    showHotkeyMenu,
    setShowHotkeyMenu,
    shortcuts: KEYBOARD_SHORTCUTS
  }
}