import { scrollBehavior } from "@/lib/design/reduced-motion"
import React, { useState, useEffect, useMemo, useRef, useCallback } from "react"
import { isInMyTasksScope } from "@/lib/my-tasks-scope"
import { completeManualOrder } from "@/lib/task-sort"
import { shouldOpenCreatedTask, type CreateTaskOptions } from '@/hooks/task-manager/create-task-options'
import { unwrapTask, unwrapList } from '@/lib/v1-response'
import { useRouter } from "next/navigation"
import { useToast } from "@/hooks/use-toast"
import { useTaskOperations } from "@/hooks/useTaskOperations"
import { playTaskCompleteSound } from "@/lib/task-sounds"
import { indentTask, outdentTask } from "@/lib/subtask-nesting"
import { useFilterState } from "@/hooks/useFilterState"
import { useTaskSearch } from "@/hooks/use-task-search"
import {
  shouldShowCompletedByFilter,
  type RecentlyCompletedWindow,
  type CompletionFilterMode
} from "@/lib/recently-completed-window"
import { shouldShowSubtasksInList } from "@/lib/list-subtask-visibility"
import { useMyTasksPreferences } from "@/hooks/useMyTasksPreferences"
import { useUserSettings } from "@/hooks/useUserSettings"
import { useOptimisticListInfo } from "@/hooks/use-optimistic-list-info"
import { apiGet, apiPost, apiPut, apiPatch, apiDelete, refusalReason } from "@/lib/api"
import { getListDisplayInfo } from "@/lib/virtual-list-utils"
import { getColumnCount } from "@/lib/layout-detection"
import {
  parseTaskInput,
  getTaskCountForList,
  getSavedFilterTaskCount,
  canEditListSettings,
  getFixedListTaskCount
} from "@/lib/task-manager-utils"
import {
  mapTaskDataForApi,
} from '@/lib/task-creation-utils'
import { applyTaskDefaultsWithPriority } from '@/lib/task-defaults-priority'
import type { Task, TaskList } from "@/types/task"
import { preloadUserAvatars } from "@/lib/image-cache"

// Import composable hooks
import { canUserManageList } from "@/lib/list-permissions"
import { scopeTasksToList, withoutList, listPath, taskDetailPath } from "@/lib/task-list-scope"
import { v1TaskUpdateBody } from "@/lib/tasks/v1-task-update-body"
import type { UseTaskManagerControllerProps } from "@/hooks/task-manager/controller-contract"
import { WAITING_PROMPT_OFFLINE } from "@/lib/waiting-prompt-offline"
import { useCompletionConfirmation } from "@/components/completion-confirmation"
import { useBulkSelection } from "@/hooks/task-manager/useBulkSelection"
import { useSelectedProjectId } from "@/hooks/use-selected-project"
import { useBulkTaskActions } from "@/hooks/task-manager/useBulkTaskActions"
import { useCarriedListDrop } from "@/hooks/task-manager/useCarriedListDrop"
import { canUserEditTask } from "@/lib/list-permissions"
import type { ClickModifiers } from "@/lib/selection"
const NO_TASK_IDS: readonly string[] = []
// On demand, not in the first load (AWTD-1593); offline the chunk cannot load, and the edit goes as asked.
const waitingPrompt = () => import("@/lib/waiting-prompt").catch(() => WAITING_PROMPT_OFFLINE)
import { postponeTaskDueDate, shiftTaskDueDate } from "@/lib/date-comparison"
import {
  useTaskListState,
  useTaskNavigation,
  useTaskPaneState,
  useTaskSelection,
  useTaskDragDrop, upsertCreatedTask
} from "@/hooks/task-manager"

// Import session handling
let useSession: any = () => ({ data: null, status: "loading" })

// Allow tests to override the session hook
if (typeof window !== "undefined" && (window as any).__TEST_USE_SESSION__) {
  useSession = (window as any).__TEST_USE_SESSION__
} else if (typeof window !== "undefined" && !window.location.hostname.includes("vusercontent.net")) {
  try {
    const { useSession: nextAuthUseSession } = require("next-auth/react")
    useSession = nextAuthUseSession
  } catch (error) {
    console.warn("NextAuth not available:", error)
  }
}

export function useTaskManagerController({
  initialSelectedListId,
  initialSelectedTaskId,
  initialSettingsPage,
  listMetadata,
  taskMetadata,
  isMobile: externalIsMobile,
  setMobileView: externalSetMobileView,
  handleMobileBack: externalHandleMobileBack,
  setShowMobileSidebar
}: UseTaskManagerControllerProps) {
  // Session management
  const sessionResult = useSession()
  const sessionData = sessionResult?.data || null
  const sessionStatus = sessionResult?.status || "loading"
  const effectiveSession = sessionData
  const { toast } = useToast()
  const router = useRouter()

  // My Tasks preferences (synced across devices via SSE)
  const myTasksPreferences = useMyTasksPreferences()

  // User settings (synced across devices via SSE)
  const { smartTaskCreationEnabled, subtaskDisplay } = useUserSettings()

  // Layout state (managed externally by useTaskManagerLayout)
  const isMobile = externalIsMobile || false

  // Modal states
  const [showAddListModal, setShowAddListModal] = useState(false)
  const [showImagePicker, setShowImagePicker] = useState(false)
  const [selectedListForImagePicker, setSelectedListForImagePicker] = useState<TaskList | null>(null)
  const [isCreatingTask, setIsCreatingTask] = useState(false)

  // Refs
  const taskManagerRef = useRef<HTMLDivElement>(null)
  const isScrollingToNewTaskRef = useRef<boolean>(false)

  // Session ready state
  const isSessionReady = useMemo(() => {
    return sessionStatus === "authenticated" && effectiveSession?.user
  }, [sessionStatus, effectiveSession])

  // === COMPOSABLE HOOKS ===

  // Task pane state (needs to be initialized early for closeTaskPaneAnimated)
  // We'll initialize this after selection, but define a temporary setter
  const [tempSelectedTaskId, setTempSelectedTaskId] = useState<string>(initialSelectedTaskId || "")
  const [tempSelectedTaskElement, setTempSelectedTaskElement] = useState<HTMLElement | null>(null)

  const taskPaneState = useTaskPaneState({
    selectedTaskId: tempSelectedTaskId,
    isMobile,
    setSelectedTaskId: setTempSelectedTaskId,
    setSelectedTaskElement: setTempSelectedTaskElement
  })

  // Navigation state (list selection, mobile view, etc.)
  const navigationState = useTaskNavigation({
    initialSelectedListId,
    initialSettingsPage,
    isMobile,
    setMobileView: externalSetMobileView,
    initialSelectedTaskId,
    loading: false, // Will be updated
    tasks: [], // Will be updated
    selectedTaskId: tempSelectedTaskId,
    setSelectedTaskId: setTempSelectedTaskId
  })

  // Task list state (tasks, lists, loading, SSE updates)
  const listState = useTaskListState({
    effectiveSession,
    selectedListId: navigationState.selectedListId,
    setSelectedListId: navigationState.setSelectedListId,
    setSelectedTaskId: setTempSelectedTaskId,
    selectedTaskId: tempSelectedTaskId
  })

  // Update navigation hook with actual task data for auto-open from URL
  useEffect(() => {
    if (initialSelectedTaskId && !listState.loading && listState.tasks.length > 0) {
      const taskExists = listState.tasks.some(t => t.id === initialSelectedTaskId)
      if (taskExists && tempSelectedTaskId !== initialSelectedTaskId) {
        setTempSelectedTaskId(initialSelectedTaskId)
        if (isMobile && externalSetMobileView) {
          requestAnimationFrame(() => {
            externalSetMobileView('task')
          })
        }
      }
    }
  }, [initialSelectedTaskId, listState.loading, listState.tasks, tempSelectedTaskId, isMobile, externalSetMobileView])

  // Close task details when switching lists
  const previousSelectedListId = useRef(navigationState.selectedListId)
  useEffect(() => {
    if (previousSelectedListId.current !== navigationState.selectedListId && tempSelectedTaskId) {
      setTempSelectedTaskId("")
    }
    previousSelectedListId.current = navigationState.selectedListId
  }, [navigationState.selectedListId, tempSelectedTaskId])

  // Task selection state
  const selectionState = useTaskSelection({
    initialSelectedTaskId,
    finalFilteredTasks: [], // Will be updated with filtered tasks below
    finalTasks: listState.finalTasks
  })

  // Sync selection state with temp state (since we had to bootstrap them)
  useEffect(() => {
    if (selectionState.selectedTaskId !== tempSelectedTaskId) {
      // Keep them in sync - selection state is the source of truth after initial render
    }
  }, [selectionState.selectedTaskId, tempSelectedTaskId])

  // Use selection state as the canonical source
  const selectedTaskId = tempSelectedTaskId
  const setSelectedTaskId = setTempSelectedTaskId
  const selectedTaskElement = tempSelectedTaskElement
  const setSelectedTaskElement = setTempSelectedTaskElement
  const selectedTaskRect = selectionState.selectedTaskRect
  const setSelectedTaskRect = selectionState.setSelectedTaskRect
  const isKeyboardScrollingRef = selectionState.isKeyboardScrollingRef

  // Filter state management
  const newFilterState = useFilterState({
    selectedListId: navigationState.selectedListId,
    currentList: listState.lists.find(l => l.id === navigationState.selectedListId), currentUserId: listState.currentUserId,
    getManualOrder: useCallback((listId: string) => {
      // The tasks this view holds: My Tasks by its scope, a list by membership.
      const relevant = listId === 'my-tasks'
        ? listState.tasks.filter(task => isInMyTasksScope(task, listState.currentUserId))
        : listState.tasks.filter(task => task.lists?.some(taskList => taskList?.id === listId))
      const list = listId === 'my-tasks' ? undefined : listState.lists.find(item => item.id === listId)
      const saved = listId === 'my-tasks' ? myTasksPreferences.filters.manualSortOrder : list?.manualSortOrder
      const order = completeManualOrder(Array.isArray(saved) ? saved : [], relevant)
      return order.length > 0 ? order : undefined
    }, [listState.lists, myTasksPreferences.filters.manualSortOrder, listState.tasks, listState.currentUserId])
  })
  const taskSearch = useTaskSearch(newFilterState.filters.search)

  const manualSortActive = useMemo(() => {
    if (!navigationState.selectedListId) return false
    if (navigationState.selectedListId === 'my-tasks') {
      return newFilterState.filters.sortBy === "manual"
    }
    const list = listState.lists.find(item => item.id === navigationState.selectedListId)
    if (!list || list.isVirtual) {
      return false
    }
    return newFilterState.filters.sortBy === "manual"
  }, [listState.lists, navigationState.selectedListId, newFilterState.filters.sortBy])

  // Task drag and drop.
  //
  // The operations are handed over as a REF because they do not exist yet:
  // useTaskOperations is constructed below and needs state this hook also uses.
  // This used to be `null as any` with a comment saying it would be reconnected
  // afterwards — it never was, so every drop on a list threw into its own catch
  // and surfaced as "Unable to update task" (task ce2553e8).
  const taskOperationsRef = useRef<{ updateTaskLists: (taskId: string, listIds: string[], currentTask?: Task) => Promise<Task | null> } | null>(null)

  const carriedListDropRef = useRef<ReturnType<typeof useCarriedListDrop> | null>(null)
  const dragDropState = useTaskDragDrop({
    carriedListDrop: carriedListDropRef,
    tasks: listState.tasks,
    lists: listState.lists,
    selectedListId: navigationState.selectedListId,
    currentUserId: listState.currentUserId,
    manualSortActive,
    myTasksManualSortOrder: myTasksPreferences.filters.manualSortOrder,
    setMyTasksManualSortOrder: myTasksPreferences.setters.setManualSortOrder,
    setTasks: listState.setTasks,
    setLists: listState.setLists,
    setSelectedTaskId,
    newTaskOperations: taskOperationsRef
  })

  // Filtered tasks
  const finalFilteredTasks = useMemo(() => {
    try {
      const currentList = listState.lists.find(l => l.id === navigationState.selectedListId)
      let filtered = [...listState.finalTasks]
      const isUniversalSearch = newFilterState.filters.search.trim().length > 0

      // Subtasks never render as top-level rows; in "indented" display mode
      // they're spliced under their parent after filtering (below).
      const subtasksByParent = new Map<string, Task[]>()
      for (const t of listState.finalTasks) {
        if (t.parentTaskId) {
          const arr = subtasksByParent.get(t.parentTaskId) || []
          arr.push(t)
          subtasksByParent.set(t.parentTaskId, arr)
        }
      }
      if (!isUniversalSearch) {
        filtered = filtered.filter(t => !t.parentTaskId)
      }

      if (isUniversalSearch) {
        const matchingTaskIds = new Set(taskSearch.taskIds)
        filtered = filtered.filter(task => matchingTaskIds.has(task.id))
      }

      // Skip list pre-filtering if in universal search mode
      if (!isUniversalSearch) {
        filtered = scopeTasksToList(filtered, navigationState.selectedListId, currentList, effectiveSession?.user?.id || '')
      }

      filtered = newFilterState.applyFiltersToTasks(
        filtered,
        effectiveSession?.user?.id,
        listState.lists,
        !isUniversalSearch,
        false,
        isUniversalSearch
      )

      // Indented display (default): splice each visible parent's subtasks
      // directly after it, following the SAME completion filter as the list
      // (per-list recentlyCompletedWindow + the active completed filter).
      //
      // Whether to splice at all combines the per-list showSubtasks toggle
      // with the user's subtaskDisplay — one rule, one module, so iOS ports
      // it rather than re-deriving it (task dce843a1).
      if (!isUniversalSearch && shouldShowSubtasksInList(currentList?.showSubtasks, subtaskDisplay) && subtasksByParent.size > 0) {
        const window = (currentList?.recentlyCompletedWindow ?? null) as RecentlyCompletedWindow | null
        const mode = newFilterState.filters.completed as CompletionFilterMode
        const now = new Date()
        // Depth-first: nested subtasks at ANY depth all render, each following
        // the list's completion filter. Depth cap 10 guards data cycles.
        const withSubtasks: Task[] = []
        const appendSubtree = (t: Task, depth: number) => {
          withSubtasks.push(depth > 0 ? { ...t, subtaskDepth: depth } : t)
          if (depth >= 10) return
          const subs = subtasksByParent.get(t.id)
          if (!subs) return
          const visible = subs
            .filter(st => shouldShowCompletedByFilter(st, mode, window, now))
            .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime())
          for (const sub of visible) appendSubtree(sub, depth + 1)
        }
        for (const t of filtered) appendSubtree(t, 0)
        return withSubtasks
      }

      return filtered
    } catch (error) {
      console.error("Error filtering tasks:", error)
      return listState.finalTasks
    }
  }, [listState.finalTasks, listState.lists, navigationState.selectedListId, effectiveSession?.user?.id, newFilterState, subtaskDisplay, taskSearch.taskIds])

  // Selected task
  const selectedTask = useMemo(() => {
    const task = listState.finalTasks.find((task: Task) => task.id === selectedTaskId)
    if (process.env.NODE_ENV === 'development' && selectedTaskId && !task) {
      console.log('[useTaskManagerController] selectedTask computation - TASK NOT FOUND:', {
        selectedTaskId,
        finalTasksCount: listState.finalTasks.length,
        isOptimisticId: selectedTaskId.startsWith('temp-')
      })
    }
    return task
  }, [listState.finalTasks, selectedTaskId])

  // Bulk edit extends the selection (ADEV-705); `selectedTaskId` stays its focus.
  // The project board draws every task of the project, not the filtered list, so a selection made
  // there is only pruned of tasks that no longer exist.
  const projectBoardOpen = Boolean(useSelectedProjectId())
  const displayedTaskIds = useMemo(
    () => (projectBoardOpen ? listState.tasks : finalFilteredTasks).map(task => task.id),
    [projectBoardOpen, listState.tasks, finalFilteredTasks],
  )
  const bulkSelection = useBulkSelection({ focusId: selectedTaskId, setFocusId: setSelectedTaskId, displayedIds: displayedTaskIds })

  // Task operations hook
  const newTaskOperations = useTaskOperations({
    session: effectiveSession,
    onTaskCreated: (task) => {
      // Opening it is the caller's choice — see handleCreateTask (AWTD-1351).
      listState.setTasks(prev => upsertCreatedTask(prev, task))

      toast({
        title: "Task created",
        description: `"${task.title}" has been added`,
        duration: 2000,
      })
    },
    onTaskUpdated: (updatedTask) => {
      listState.setTasks(prev => prev.map(task =>
        task.id === updatedTask.id ? updatedTask : task
      ))
    },
    onTaskDeleted: (taskId) => {
      listState.setTasks(prev => prev.filter(task => task.id !== taskId))
      if (selectedTaskId === taskId) {
        setSelectedTaskId("")
      }
      toast({
        title: "Task deleted",
        description: "The task has been removed",
        duration: 2000,
      })
    }
  })

  // Attach the operations the drag hook is holding a ref to. Assigning during
  // render is safe here — it is a ref, not state, and the hook only reads it
  // inside an event handler, long after this line has run.
  taskOperationsRef.current = newTaskOperations

  // Derived state
  const availableUsers = useMemo(() => {
    const allUsers = new Map()

    listState.lists.forEach(list => {
      if (list.owner) allUsers.set(list.owner.id, list.owner)
      if (list.listMembers) {
        list.listMembers.forEach(lm => {
          if (lm.user) allUsers.set(lm.user.id, lm.user)
        })
      }
    })

    listState.finalTasks.forEach(task => {
      if (task.assignee) allUsers.set(task.assignee.id, task.assignee)
      if (task.creator) allUsers.set(task.creator.id, task.creator)
    })

    return Array.from(allUsers.values())
  }, [listState.lists, listState.finalTasks])

  // Memoized count functions for sidebar
  const getTaskCountForListMemo = useCallback((listId: string) => {
    return getTaskCountForList(listState.finalTasks, listId)
  }, [listState.finalTasks])

  const getSavedFilterTaskCountMemo = useCallback((list: TaskList) => {
    return getSavedFilterTaskCount(listState.finalTasks, list, effectiveSession?.user?.id)
  }, [listState.finalTasks, effectiveSession?.user?.id])

  const getFixedListTaskCountMemo = useCallback((listType: string) => {
    return getFixedListTaskCount(listState.finalTasks, listType, effectiveSession?.user?.id, { completionFilter: myTasksPreferences.filters.completion as CompletionFilterMode })
  }, [listState.finalTasks, effectiveSession?.user?.id, myTasksPreferences.filters.completion])

  // Permission functions
  const listPermissionCacheRef = useRef<Map<string, boolean>>(new Map())
  useEffect(() => {
    listPermissionCacheRef.current.clear()
  }, [effectiveSession?.user?.id, listState.lists])

  const canEditListSettingsById = useCallback((list: TaskList) => {
    const cacheKey = `${list.id}-${effectiveSession?.user?.id}-${list.ownerId}`
    const cache = listPermissionCacheRef.current
    if (cache.has(cacheKey)) {
      return cache.get(cacheKey)!
    }
    const result = canEditListSettings(list, effectiveSession?.user?.id)
    cache.set(cacheKey, result)
    return result
  }, [effectiveSession?.user?.id])

  // Optimistic list info for instant switching
  const { currentListInfo } = useOptimisticListInfo({
    selectedListId: navigationState.selectedListId,
    lists: listState.lists,
    getListDisplayInfo
  })

  const getSelectedListInfo = useCallback(() => currentListInfo, [currentListInfo])

  // Navigate to settings: first animate the task pane closed (if open) so the
  // detail panel doesn't pop out abruptly when settings slides in.
  const navigateToSettingsWithClose = useCallback((page: string) => {
    if (selectedTaskId) {
      taskPaneState.closeTaskPaneAnimated()
    }
    navigationState.navigateToSettings(page)
  }, [selectedTaskId, taskPaneState, navigationState])

  // Close task detail
  const closeTaskDetail = useCallback(() => {
    // Use animated close on desktop, instant on mobile
    taskPaneState.closeTaskPaneAnimated()

    if (selectedTaskId) {
      window.history.replaceState(null, '', taskDetailPath(navigationState.selectedListId))
    }
  }, [taskPaneState, selectedTaskId, navigationState.selectedListId])

  // Task click handler
  const handleTaskClick = useCallback((taskId: string, taskElement?: HTMLElement, modifiers?: ClickModifiers) => {
    setShowMobileSidebar?.(false)

    // Shift+click extends from the anchor and Cmd/Ctrl+click toggles one (ADEV-705). Core decides;
    // with no answer the click is an ordinary one.
    if (modifiers?.shiftKey || modifiers?.metaKey || modifiers?.ctrlKey) {
      const next = bulkSelection.gesture({ kind: modifiers.shiftKey ? 'extend' : 'toggle', id: taskId }, modifiers.displayedIds, modifiers.visibleIds)
      if (next) {
        if (next.focus === taskId && taskElement) {
          setSelectedTaskElement(taskElement)
          setSelectedTaskRect(taskElement.getBoundingClientRect())
        }
        window.history.replaceState(null, '', taskDetailPath(navigationState.selectedListId, next.focus ?? undefined))
        return
      }
    }

    // A plain click returns several to one; it never closes the pane it is about to show.
    if (bulkSelection.isMultiple) bulkSelection.gesture({ kind: 'click', id: taskId })
    else if (selectedTaskId === taskId) {
      taskPaneState.closeTaskPaneAnimated()
      if (isMobile) {
        navigationState.setMobileViewSafe('list')
      }
      window.history.replaceState(null, '', taskDetailPath(navigationState.selectedListId))
      return
    }

    setSelectedTaskId(taskId)

    if (taskElement) {
      setSelectedTaskElement(taskElement)
      setSelectedTaskRect(taskElement.getBoundingClientRect())
    }

    window.history.replaceState(null, '', taskDetailPath(navigationState.selectedListId, taskId))

    if (isMobile) {
      navigationState.setMobileViewSafe('task')
    }
  }, [
    selectedTaskId,
    bulkSelection,
    isMobile,
    navigationState,
    taskPaneState,
    setSelectedTaskId,
    setSelectedTaskElement,
    setSelectedTaskRect,
    setShowMobileSidebar
  ])

  // === TASK MANAGEMENT METHODS ===

  const handleUpdateTask = useCallback(async (requestedTask: Task) => {
    try {
      const originalTask = listState.tasks.find(task => task.id === requestedTask.id)
      if (!originalTask) {
        throw new Error("Task not found")
      }

      // A move INTO Waiting (or a create into it) first asks what it waits for (Jon, 2026-11-12).
      await (await waitingPrompt()).sendWithWaitingPrompt(originalTask, requestedTask, async (updatedTask, waitingFields) => {
        const optimisticTask = { ...updatedTask, updatedAt: new Date() }
        listState.setTasks(prevTasks => {
          return prevTasks.map((task) => {
            if (task.id === optimisticTask.id) {
              playTaskCompleteSound(task.completed, optimisticTask.completed)
              return optimisticTask
            }
            return task
          })
      })

      toast({
        title: "Success",
        description: "Task updated successfully!",
        duration: 1500,
      })

      try {
        const apiData = { ...v1TaskUpdateBody(updatedTask, originalTask), ...waitingFields }

        const response = await apiPut(`/api/v1/tasks/${updatedTask.id}`, apiData)
        const realUpdatedTask = unwrapTask<Task>(await response.json())

        if (realUpdatedTask) {
          listState.setTasks(prevTasks => prevTasks.map((task) =>
            task.id === realUpdatedTask.id ? realUpdatedTask : task
          ))
        }

      } catch (error) {
        console.error("Error updating task:", error)
        listState.setTasks(prevTasks => prevTasks.map((task) =>
          task.id === originalTask.id ? originalTask : task
        ))
        // A 422 asking for a wait condition (or, ADEV-282, a Pending results one) is answered by the prompt, not a toast.
        if ((await waitingPrompt()).needsPromptAnswer(error, waitingFields)) throw error
        toast({
          title: "Error",
          description: refusalReason(error) ?? "Failed to update task. Please try again.",
          variant: "destructive",
          duration: 1500,
        })
        throw error
      }
      })

    } catch (error) {
      console.error("Error updating task:", error)
      toast({
        title: "Error",
        description: "Failed to update task. Please try again.",
        variant: "destructive",
        duration: 1500,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listState.tasks, listState.setTasks, toast])

  const handleLocalUpdateTask = useCallback((updatedTaskOrFn: Task | ((taskId: string, currentTask: Task) => Task)) => {
    listState.setTasks(prevTasks => prevTasks.map(task => {
      if (typeof updatedTaskOrFn === 'function') {
        return updatedTaskOrFn(task.id, task)
      } else if (task.id === updatedTaskOrFn.id) {
        return { ...task, ...updatedTaskOrFn }
      }
      return task
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listState.setTasks]) as (updatedTaskOrFn: Task | ((taskId: string, currentTask: Task) => Task)) => void

  const handleToggleTaskComplete = useCallback(async (taskId: string) => {
    const taskToUpdate = listState.tasks.find((task) => task.id === taskId)
    if (taskToUpdate) {
      await handleUpdateTask({ ...taskToUpdate, completed: !taskToUpdate.completed })
    }
  }, [listState.tasks, handleUpdateTask])

  const handleDeleteTask = useCallback(async (taskId: string) => {
    try {
      const taskToDelete = listState.tasks.find(task => task.id === taskId)
      if (!taskToDelete) {
        throw new Error("Task not found")
      }

      listState.setTasks(prevTasks => prevTasks.filter((task) => task.id !== taskId))

      const shouldClosePage = selectedTaskId === taskId
      const isMobileDevice = externalIsMobile

      toast({
        title: "Success",
        description: "Task deleted successfully!",
        duration: 1500,
      })

      try {
        await apiDelete(`/api/v1/tasks/${taskId}`)

        if (shouldClosePage) {
          setSelectedTaskId("")
          if (isMobileDevice && externalHandleMobileBack) {
            externalHandleMobileBack()
          }
        }

      } catch (error) {
        console.error("Error deleting task:", error)
        listState.setTasks(prevTasks => [taskToDelete, ...prevTasks])

        if (shouldClosePage) {
          setSelectedTaskId("")
          if (isMobileDevice && externalHandleMobileBack) {
            externalHandleMobileBack()
          }
        }

        toast({
          title: "Error",
          description: "Failed to delete task. Please try again.",
          variant: "destructive",
          duration: 1500,
        })
        throw error
      }
    } catch (error) {
      console.error("Error deleting task:", error)
      toast({
        title: "Error",
        description: "Failed to delete task. Please try again.",
        variant: "destructive",
        duration: 1500,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listState.tasks, listState.setTasks, selectedTaskId, toast, externalIsMobile, externalHandleMobileBack, setSelectedTaskId])

  const handleCreateTask = useCallback(async (
    taskTitle: string,
    options?: CreateTaskOptions
  ): Promise<string | null> => {
    if (!effectiveSession?.user || !taskTitle.trim() || isCreatingTask) {
      return null
    }

    setIsCreatingTask(true)

    try {
      const parsedTask = parseTaskInput(taskTitle.trim(), navigationState.selectedListId, effectiveSession, listState.lists, !smartTaskCreationEnabled)

      const currentList = navigationState.selectedListId !== "my-tasks"
        ? listState.lists.find(l => l.id === navigationState.selectedListId) || null
        : null

      const hashtagLists = parsedTask.listIds
        .map(listId => listState.lists.find(l => l.id === listId))
        .filter((list): list is TaskList => list !== undefined)

      const myTasksFilterDefaults = navigationState.selectedListId === "my-tasks" ? {
        priority: myTasksPreferences.filters.priority,
        dueDate: myTasksPreferences.filters.dueDate,
      } : undefined

      const parsedValuesWithOverrides = {
        priority: options?.priority !== undefined ? options.priority : parsedTask.priority,
        assigneeId: options?.assigneeId !== undefined ? options.assigneeId : parsedTask.assigneeId,
        dueDateTime: parsedTask.dueDateTime || undefined,
        repeating: parsedTask.repeating,
        isPrivate: parsedTask.isPrivate,
      }

      const defaults = applyTaskDefaultsWithPriority({
        parsedValues: parsedValuesWithOverrides,
        currentList,
        hashtagLists,
        userId: effectiveSession.user.id,
        myTasksFilters: myTasksFilterDefaults,
      })

      const taskDataWithDefaults = {
        title: parsedTask.title,
        description: "",
        listIds: options?.listIds
          ? Array.from(new Set(options.listIds))
          : parsedTask.listIds.length > 0
            ? parsedTask.listIds
            : (navigationState.selectedListId !== "my-tasks" ? [navigationState.selectedListId] : []),
        priority: defaults.priority,
        dueDateTime: defaults.dueDateTime,
        isAllDay: defaults.isAllDay,
        assigneeId: defaults.assigneeId,
        repeating: defaults.repeating,
        isPrivate: defaults.isPrivate,
        customRepeatingData: parsedTask.customRepeatingData || null,
        statusRole: options?.statusRole,
        parentTaskId: options?.parentTaskId ?? undefined,
      }

      const waitingFields = await (await waitingPrompt()).waitingFieldsForCreate(options?.statusRole, taskDataWithDefaults)
      if (waitingFields === null) return null
      toast({
        title: "Creating task...",
        description: `"${taskTitle}" is being added`,
        duration: 1500,
      })

      const apiTaskData = { ...mapTaskDataForApi(taskDataWithDefaults), ...waitingFields }
      const created = await newTaskOperations.createTask(apiTaskData)

      // Through the click path, so the selection and `?task=` agree (AWTD-1351).
      if (created && shouldOpenCreatedTask(options, getColumnCount())) {
        handleTaskClick(created.id)
      }

      return null

    } catch (error) {
      console.error('Error creating task:', error)
      toast({
        title: "Error",
        description: "Failed to create task. Please try again.",
        variant: "destructive",
        duration: 2000,
      })
      return null
    } finally {
      setIsCreatingTask(false)
    }
  }, [effectiveSession, navigationState.selectedListId, listState.lists, newTaskOperations, toast, isCreatingTask, myTasksPreferences.filters.priority, myTasksPreferences.filters.dueDate, smartTaskCreationEnabled, handleTaskClick])

  const handleQuickCreateTask = useCallback(async (title: string, options?: CreateTaskOptions): Promise<string | null> => {
    try {
      await handleCreateTask(title, options)
      return null
    } catch (error) {
      console.error('Error in quick create:', error)
      return null
    }
  }, [handleCreateTask])

  const handleCreateNewTask = useCallback(() => {
    // Stub: keyboard shortcut "n" hook; real new-task creation happens through
    // the inline task creation UI. Kept to preserve the shortcut wiring.
  }, [])

  // === LIST MANAGEMENT METHODS ===

  const handleCreateList = useCallback(async (listData: { name: string; description: string; memberEmails: string[]; projectId?: string }) => {
    try {
      // apiPost, not fetch: /api/v1/lists is one of the shapes lib/api queues,
      // so creating a list offline now survives to the next connection instead
      // of failing at the network call (task b8b21855). apiPost throws on a
      // non-ok response, so the explicit check is gone.
      const response = await apiPost('/api/v1/lists', {
        name: listData.name,
        description: listData.description,
        privacy: 'PRIVATE',
        memberEmails: listData.memberEmails, projectId: listData.projectId, // IN the project, one write (AWTD-1703)
      })

      // v1 sends { list, meta }, offline the bare list; a raw body crashed the merge (AWTD-1635)
      const newList = unwrapList<TaskList>(await response.json())
      if (newList) listState.setLists(prev => [...prev, newList])

      toast({
        title: "List created",
        description: `"${listData.name}" has been created`,
        duration: 2000,
      })

      setShowAddListModal(false)
      await listState.loadData()

      if (newList?.id) {
        navigationState.setSelectedListId(newList.id)
      }

    } catch (error) {
      console.error('Error creating list:', error)
      toast({
        title: "Error",
        description: "Failed to create list. Please try again.",
        variant: "destructive",
        duration: 2000,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listState.setLists, listState.loadData, toast, navigationState.setSelectedListId])

  const handleCopyList = useCallback(async (listId: string) => {
    try {
      const sourceList = [...listState.lists, ...listState.publicLists].find(l => l.id === listId)
      const isUserOwnerOrAdmin = sourceList && (
        (!!effectiveSession?.user?.id &&
          canUserManageList({ id: effectiveSession.user.id }, sourceList as never))
      )

      const shouldAssignToUser = !navigationState.isViewingFromFeatured || !isUserOwnerOrAdmin

      const response = await apiPost(`/api/v1/lists/${listId}/copy`, {
        includeTasks: true,
        preserveTaskAssignees: false,
        assignToUser: shouldAssignToUser
      })

      if (!response.ok) {
        throw new Error('Failed to copy list')
      }

      const result = await response.json()

      if (result.list) {
        listState.setLists(prev => [...prev, result.list])

        if (result.list?.id) {
          navigationState.setSelectedListId(result.list.id)
        }

        if (result.list.tasks && result.list.tasks.length > 0) {
          const tasksWithLists = result.list.tasks.map((task: any) => {
            if (!task.lists || task.lists.length === 0) {
              return {
                ...task,
                lists: [{ id: result.list.id, name: result.list.name }]
              }
            }
            return task
          })

          listState.setTasks(prev => [...tasksWithLists, ...prev])

          const shouldAutoOpen = getColumnCount() >= 2
          if (shouldAutoOpen && tasksWithLists.length > 0) {
            setSelectedTaskId(tasksWithLists[0].id)
          }
        }
      }

      toast({
        title: "List copied",
        description: `"${result.list?.name || 'List'}" has been copied${result.copiedTasksCount ? ` with ${result.copiedTasksCount} tasks` : ''}`,
        duration: 3000,
      })

    } catch (error) {
      console.error('Error copying list:', error)
      toast({
        title: "Error",
        description: "Failed to copy list. Please try again.",
        variant: "destructive",
        duration: 2000,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast, navigationState.setSelectedListId, listState.setLists, listState.setTasks, setSelectedTaskId, listState.lists, listState.publicLists, effectiveSession, navigationState.isViewingFromFeatured])

  const handleCopyTask = useCallback(async (taskId: string, targetListId?: string, includeComments?: boolean) => {
    try {
      const response = await apiPost(`/api/v1/tasks/${taskId}/copy`, {
        targetListId,
        preserveDueDate: true,
        preserveAssignee: false,
        includeComments: includeComments || false
      })

      if (!response.ok) {
        throw new Error('Failed to copy task')
      }

      const result = await response.json()

      if (result.task) {
        if (!result.task.lists || result.task.lists.length === 0) {
          result.task.lists = targetListId ? [{ id: targetListId }] : []
        }

        const taskWithLists = {
          ...result.task,
          lists: result.task.lists || (targetListId ? [{ id: targetListId }] : [])
        }

        // The response wins over this tab's own task_created echo (AWTD-1497).
        listState.setTasks(prev => upsertCreatedTask(prev, taskWithLists))

        const shouldAutoOpen = getColumnCount() >= 2
        if (shouldAutoOpen) {
          setSelectedTaskId(taskWithLists.id)
        }
      } else {
        throw new Error('No task data returned from API')
      }

      toast({
        title: "Task copied",
        description: `"${result.task.title}" has been copied${includeComments ? ' with comments' : ''}`,
        duration: 3000,
      })

    } catch (error) {
      console.error('Error copying task:', error)
      toast({
        title: "Error",
        description: "Failed to copy task. Please try again.",
        variant: "destructive",
        duration: 2000,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast, listState.setTasks, setSelectedTaskId])

  const handleDeleteList = useCallback(async (listId: string) => {
    try {
      const listToDelete = listState.lists.find(l => l.id === listId)
      const taskCount = listToDelete?.tasks?.length || 0

      await apiDelete(`/api/v1/lists/${listId}`)


      listState.setLists(prev => {
        const updatedLists = prev.filter(list => list.id !== listId)

        if (navigationState.selectedListId === listId) {
          const nextListId = updatedLists.length > 0 ? updatedLists[0].id : "my-tasks"
          navigationState.setSelectedListId(nextListId)
          // The URL moves too, or a reload lands on "List Not Available" (AWTD-1419).
          window.history.replaceState(null, '', listPath(nextListId))
        }

        return updatedLists
      })

      // Its tasks survive the delete, without the list (AWTD-1419).
      listState.setTasks(prev => withoutList(prev, listId))

      toast({
        title: "Success",
        description: "List deleted successfully!",
        duration: 1500,
      })
    } catch (error) {
      console.error("Error deleting list:", error)
      toast({
        title: "Error",
        description: "Failed to delete list. Please try again.",
        variant: "destructive",
        duration: 1500,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listState.lists, listState.setLists, listState.setTasks, navigationState.selectedListId, navigationState.setSelectedListId, toast])

  const handleUpdateList = useCallback(async (updatedList: TaskList) => {
    if (!effectiveSession?.user) return

    try {
      const originalList = listState.lists.find(l => l.id === updatedList.id)
      const fieldsChanged: string[] = []
      if (originalList) {
        if (originalList.name !== updatedList.name) fieldsChanged.push('name')
        if (originalList.description !== updatedList.description) fieldsChanged.push('description')
        if (originalList.privacy !== updatedList.privacy) fieldsChanged.push('privacy')
        if (originalList.color !== updatedList.color) fieldsChanged.push('color')
        if (originalList.isFavorite !== updatedList.isFavorite) fieldsChanged.push('isFavorite')
        if (originalList.defaultPriority !== updatedList.defaultPriority) fieldsChanged.push('defaultPriority')
        if (originalList.defaultAssigneeId !== updatedList.defaultAssigneeId) fieldsChanged.push('defaultAssignee')
        if (originalList.defaultDueDate !== updatedList.defaultDueDate) fieldsChanged.push('defaultDueDate')
      }

      listState.setLists((prevLists: TaskList[]) =>
        prevLists.map((list: TaskList) =>
          list.id === updatedList.id ? updatedList : list
        )
      )

      const response = await apiPut(`/api/v1/lists/${updatedList.id}`, updatedList)

      if (!response.ok) {
        await listState.loadData()
        throw new Error(`Failed to update list: ${response.status} ${response.statusText}`)
      }

      // v1 wraps: PUT /api/v1/lists/:id returns { list, meta }. Reading `.id`
      // off the envelope gave undefined, so the reconcile below matched NO
      // list and the server's version — including any field it normalises, and
      // taskCount — was silently dropped, leaving the optimistic value in
      // place until a reload. (Task 72717eff.)
      const result = unwrapList<TaskList>(await response.json())

      if (fieldsChanged.length > 0) {
      }

      // A null here means the body was neither shape — keep the optimistic
      // value rather than writing a null into the list array.
      if (result) {
        listState.setLists((prevLists: TaskList[]) =>
          prevLists.map((list: TaskList) =>
            list.id === result.id ? result : list
          )
        )
      }

      toast({
        title: "List updated",
        description: `"${updatedList.name}" has been updated successfully.`,
        duration: 2000,
      })

    } catch (error) {
      console.error('Error updating list:', error)
      toast({
        title: "Error",
        description: `Failed to update list settings: ${error instanceof Error ? error.message : 'Unknown error'}`,
        variant: "destructive",
        duration: 3000,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listState.lists, listState.setLists, listState.loadData, effectiveSession?.user, toast])

  const handleToggleListFavorite = useCallback(async (listId: string) => {
    if (!effectiveSession?.user) return

    const list = listState.lists.find(l => l.id === listId)
    if (!list) return

    const newFavorite = !list.isFavorite

    // Optimistic update
    listState.setLists((prev: TaskList[]) =>
      prev.map((l: TaskList) =>
        l.id === listId ? { ...l, isFavorite: newFavorite, favoriteOrder: newFavorite ? 1 : null } : l
      )
    )

    try {
      // Use the dedicated favorite endpoint — allows any list member, not just owner/admin.
      // apiPatch, not fetch, so the toggle queues offline rather than rolling
      // back a change the user made deliberately (task b8b21855); it throws on
      // a non-ok response, which the catch below already handles.
      const res = await apiPatch(`/api/v1/lists/${listId}/favorite`, { isFavorite: newFavorite })

      const data = await res.json()
      if (data.list) {
        listState.setLists((prev: TaskList[]) =>
          prev.map((l: TaskList) => l.id === listId ? { ...l, ...data.list } : l)
        )
      }
    } catch (error) {
      // Rollback optimistic update
      listState.setLists((prev: TaskList[]) =>
        prev.map((l: TaskList) =>
          l.id === listId ? { ...l, isFavorite: list.isFavorite, favoriteOrder: list.favoriteOrder } : l
        )
      )
      console.error('Error toggling list favorite:', error)
      toast({
        title: "Error",
        description: "Failed to update list favorite status",
        variant: "destructive",
        duration: 2000,
      })
    }
    // Why: depend on specific listState properties rather than the whole
    // listState object so this callback isn't re-created on every parent
    // render (listState is returned fresh from useTaskListState each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listState.lists, listState.setLists, effectiveSession, toast])

  const handleSaveListFilters = useCallback(async (listId: string, filters: Partial<TaskList>) => {
    if (!effectiveSession?.user) return

    const list = listState.lists.find(l => l.id === listId)
    if (!list) return

    if (!canEditListSettings(list, effectiveSession.user.id)) {
      return
    }

    try {
      const updatedList = { ...list, ...filters }
      await handleUpdateList(updatedList)
    } catch (error) {
      console.error('Error saving list filters:', error)
      toast({
        title: "Error",
        description: "Failed to save list filters",
        variant: "destructive",
        duration: 2000,
      })
    }
  }, [listState.lists, handleUpdateList, effectiveSession, toast])

  const handleLeaveList = useCallback(async (list: TaskList, isOwnerLeaving?: boolean) => {
    if (!effectiveSession?.user) return
    try {
      listState.setLists((prevLists: TaskList[]) => prevLists.filter(l => l.id !== list.id))

      toast({
        title: "Success",
        description: `Left "${list.name}" successfully`,
        duration: 2000,
      })

      const response = await apiPost(`/api/v1/lists/${list.id}/leave`, {})

      if (navigationState.selectedListId === list.id) {
        const remainingLists = listState.lists.filter(l => l.id !== list.id)
        const nextListId = remainingLists.length > 0 ? remainingLists[0].id : 'all'
        navigationState.setSelectedListId(nextListId)
      }
    } catch (error) {
      console.error('Error leaving list:', error)
      await listState.loadData()
      toast({
        title: "Error",
        description: "Failed to leave list. Please try again.",
        duration: 2000,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listState.lists, listState.setLists, listState.loadData, navigationState.selectedListId, navigationState.setSelectedListId, effectiveSession, toast])

  // Image picker handlers
  const handleListImageClick = useCallback((listId: string) => {
    const list = listState.lists.find(l => l.id === listId) || listMetadata

    if (list && canEditListSettings(list, effectiveSession?.user?.id)) {
      setSelectedListForImagePicker(list)
      setShowImagePicker(true)
    } else if (list) {
      toast({
        title: "Access Denied",
        description: "Only list owners and admins can change list images.",
        variant: "destructive",
        duration: 3000,
      })
    }
  }, [listState.lists, listMetadata, effectiveSession?.user, toast])

  const handleImagePickerSelect = useCallback(async (imageUrl: string, type: 'placeholder' | 'custom' | 'generated') => {
    if (!selectedListForImagePicker) return

    try {
      const updatedList = { ...selectedListForImagePicker, imageUrl }
      await apiPut(`/api/v1/lists/${selectedListForImagePicker.id}`, { imageUrl })

      listState.setLists(prevLists =>
        prevLists.map(list =>
          list.id === selectedListForImagePicker.id ? updatedList : list
        )
      )

      setShowImagePicker(false)
      setSelectedListForImagePicker(null)

      toast({
        title: "Image Updated",
        description: "List image has been successfully updated.",
        duration: 2000,
      })
    } catch (error) {
      console.error('Error updating list image:', error)
      toast({
        title: "Error",
        description: "Failed to update list image. Please try again.",
        variant: "destructive",
        duration: 3000,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedListForImagePicker, listState.setLists, toast])

  const handleImagePickerCancel = useCallback(() => {
    setShowImagePicker(false)
    setSelectedListForImagePicker(null)
  }, [])

  // === KEYBOARD SHORTCUT HANDLERS ===

  const handleSelectNextTask = useCallback(() => {
    if (!finalFilteredTasks.length) return
    const currentIndex = finalFilteredTasks.findIndex(task => task.id === selectedTaskId)
    const nextIndex = currentIndex < finalFilteredTasks.length - 1 ? currentIndex + 1 : 0
    const nextTask = finalFilteredTasks[nextIndex]
    if (nextTask) {
      // Navigate to task
      setSelectedTaskId(nextTask.id)

      document.querySelectorAll('[data-task-id]').forEach(el => {
        if (el instanceof HTMLElement) {
          el.style.pointerEvents = 'none'
          setTimeout(() => { el.style.pointerEvents = '' }, 0)
        }
      })

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const taskElement = document.querySelector(`[data-task-id="${nextTask.id}"]`) as HTMLElement
          if (taskElement) {
            setSelectedTaskElement(taskElement)
            setSelectedTaskRect(taskElement.getBoundingClientRect())
            isKeyboardScrollingRef.current = true
            taskElement.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest', inline: 'nearest' })
            setTimeout(() => {
              isKeyboardScrollingRef.current = false
            }, 500)
          }
        })
      })
    }
  }, [finalFilteredTasks, selectedTaskId, setSelectedTaskId, setSelectedTaskElement, setSelectedTaskRect, isKeyboardScrollingRef])

  const handleSelectPreviousTask = useCallback(() => {
    if (!finalFilteredTasks.length) return
    const currentIndex = finalFilteredTasks.findIndex(task => task.id === selectedTaskId)
    const prevIndex = currentIndex > 0 ? currentIndex - 1 : finalFilteredTasks.length - 1
    const prevTask = finalFilteredTasks[prevIndex]
    if (prevTask) {
      setSelectedTaskId(prevTask.id)

      document.querySelectorAll('[data-task-id]').forEach(el => {
        if (el instanceof HTMLElement) {
          el.style.pointerEvents = 'none'
          setTimeout(() => { el.style.pointerEvents = '' }, 0)
        }
      })

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const taskElement = document.querySelector(`[data-task-id="${prevTask.id}"]`) as HTMLElement
          if (taskElement) {
            setSelectedTaskElement(taskElement)
            setSelectedTaskRect(taskElement.getBoundingClientRect())
            isKeyboardScrollingRef.current = true
            taskElement.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest', inline: 'nearest' })
            setTimeout(() => {
              isKeyboardScrollingRef.current = false
            }, 500)
          }
        })
      })
    }
  }, [finalFilteredTasks, selectedTaskId, setSelectedTaskId, setSelectedTaskElement, setSelectedTaskRect, isKeyboardScrollingRef])

  // Shift+arrow grows the selection a task at a time; Escape returns to one (ADEV-705).
  const handleExtendSelection = useCallback((direction: 'up' | 'down') => {
    const next = bulkSelection.gesture({ kind: 'step', direction })
    if (!next?.focus) return
    requestAnimationFrame(() => {
      document.querySelector(`[data-task-id="${next.focus}"]`)?.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest', inline: 'nearest' })
    })
  }, [bulkSelection])

  /** True when it did something, so Escape is only taken from the page when there was a selection to collapse. */
  const handleClearSelection = useCallback(() => {
    if (!bulkSelection.isMultiple) return false
    return bulkSelection.gesture({ kind: 'clear' }) !== null
  }, [bulkSelection])

  const handleToggleTaskPanel = useCallback(() => {
    if (selectedTaskId) {
      closeTaskDetail()
    }
  }, [selectedTaskId, closeTaskDetail])

  const handleCycleListFilters = useCallback(() => {
    const systemLists = ["my-tasks", "today", "not-in-list", "public", "assigned"]
    const allListIds = [...systemLists, ...listState.lists.map(list => list.id)]
    const currentIndex = allListIds.findIndex(id => id === navigationState.selectedListId)
    const nextIndex = (currentIndex + 1) % allListIds.length
    navigationState.setSelectedListId(allListIds[nextIndex])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listState.lists, navigationState.selectedListId, navigationState.setSelectedListId])

  const handleJumpToDate = useCallback(() => {
    navigationState.setSelectedListId("today")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigationState.setSelectedListId])

  const handleNewTask = useCallback(() => {
    handleCreateNewTask()
  }, [handleCreateNewTask])

  // Asks first when the task is not yours (ADEV-56); TaskManager renders the dialog.
  const { request: requestCompletion, dialog: completionConfirmationDialog } = useCompletionConfirmation(effectiveSession?.user?.id)
  // With several selected, the shortcuts below act on all of them (ADEV-705): core plans which
  // tasks each reaches, and a task the person cannot edit is skipped and reported.
  const canEditSelected = useCallback((task: Task) => {
    const list = task.lists?.[0] || listState.lists.find(l => l.id === navigationState.selectedListId)
    return list ? canUserEditTask(effectiveSession?.user, task, list) : true
  }, [listState.lists, navigationState.selectedListId, effectiveSession?.user])
  carriedListDropRef.current = useCarriedListDrop({
    tasks: listState.tasks,
    lists: listState.lists,
    selectedListId: navigationState.selectedListId,
    selectedIds: bulkSelection.isMultiple ? bulkSelection.selectedIds : NO_TASK_IDS,
    canEdit: canEditSelected,
    operations: taskOperationsRef,
    setTasks: listState.setTasks,
  })
  const bulkActions = useBulkTaskActions({
    selectedIds: bulkSelection.selectedIds,
    tasks: listState.tasks,
    canEdit: canEditSelected,
    updateTask: handleUpdateTask,
    deleteTask: handleDeleteTask,
  })
  const handleCompleteTask = useCallback(() => {
    if (bulkSelection.isMultiple) void bulkActions.complete()
    else if (selectedTask) requestCompletion(selectedTask, () => { void handleToggleTaskComplete(selectedTask.id) })
  }, [bulkSelection.isMultiple, bulkActions, selectedTask, handleToggleTaskComplete, requestCompletion])

  const handleDeleteSelection = useCallback(() => {
    if (bulkSelection.isMultiple) bulkActions.requestDelete()
    else if (selectedTaskId) void handleDeleteTask(selectedTaskId)
  }, [bulkSelection.isMultiple, bulkActions, selectedTaskId, handleDeleteTask])

  const handlePostponeTask = useCallback(async () => {
    if (bulkSelection.isMultiple) { await bulkActions.postpone(); return }
    if (!selectedTask) return
    await handleUpdateTask({ ...selectedTask, ...postponeTaskDueDate(selectedTask.dueDateTime, !!selectedTask.isAllDay) })
  }, [bulkSelection.isMultiple, bulkActions, selectedTask, handleUpdateTask])

  const handleRemoveDueDate = useCallback(async () => {
    if (bulkSelection.isMultiple) { await bulkActions.removeDueDate(); return }
    if (!selectedTask) return
    const updatedTask = { ...selectedTask, dueDateTime: null, isAllDay: false }
    await handleUpdateTask(updatedTask)
  }, [bulkSelection.isMultiple, bulkActions, selectedTask, handleUpdateTask])

  const handleSetPriority = useCallback(async (priority: 0 | 1 | 2 | 3) => {
    if (bulkSelection.isMultiple) { await bulkActions.setPriority(priority); return }
    if (!selectedTask) return
    const updatedTask = { ...selectedTask, priority }
    await handleUpdateTask(updatedTask)
  }, [bulkSelection.isMultiple, bulkActions, selectedTask, handleUpdateTask])

  const handleMakeDueDateEarlier = useCallback(async () => {
    if (bulkSelection.isMultiple) { await bulkActions.makeDueDateEarlier(); return }
    if (!selectedTask) return
    await handleUpdateTask({ ...selectedTask, ...shiftTaskDueDate(selectedTask.dueDateTime, !!selectedTask.isAllDay, -1) })
  }, [bulkSelection.isMultiple, bulkActions, selectedTask, handleUpdateTask])

  const handleMakeDueDateLater = useCallback(async () => {
    if (bulkSelection.isMultiple) { await bulkActions.makeDueDateLater(); return }
    if (!selectedTask) return
    await handleUpdateTask({ ...selectedTask, ...shiftTaskDueDate(selectedTask.dueDateTime, !!selectedTask.isAllDay, 1) })
  }, [bulkSelection.isMultiple, bulkActions, selectedTask, handleUpdateTask])

  const handleEditTaskLists = useCallback(() => {
    if (selectedTask && !selectedTaskId) {
      setSelectedTaskId(selectedTask.id)
    }
  }, [selectedTask, selectedTaskId, setSelectedTaskId])

  const handleEditTaskTitle = useCallback(() => {
    if (selectedTask && !selectedTaskId) {
      setSelectedTaskId(selectedTask.id)
    }
  }, [selectedTask, selectedTaskId, setSelectedTaskId])

  const handleEditTaskDescription = useCallback(() => {
    if (selectedTask && !selectedTaskId) {
      setSelectedTaskId(selectedTask.id)
    }
  }, [selectedTask, selectedTaskId, setSelectedTaskId])

  const handleAddTaskComment = useCallback(() => {
    if (selectedTask && !selectedTaskId) {
      setSelectedTaskId(selectedTask.id)
    }
  }, [selectedTask, selectedTaskId, setSelectedTaskId])

  const handleAssignToNoOne = useCallback(async () => {
    if (bulkSelection.isMultiple) { await bulkActions.assignToNoOne(); return }
    if (!selectedTask) return
    const updatedTask = { ...selectedTask, assigneeId: null }
    await handleUpdateTask(updatedTask)
  }, [bulkSelection.isMultiple, bulkActions, selectedTask, handleUpdateTask])

  // Nesting by keyboard. The rules live in lib/subtask-nesting so this and the iOS/Mac
  // port cannot disagree about what a keystroke means; both return null for a no-op, so
  // pressing the key on a task with nowhere to go never becomes a write.
  const handleOutdentTask = useCallback(async () => {
    if (!selectedTask) return
    const change = outdentTask(selectedTask, listState.tasks)
    if (!change) return
    await handleUpdateTask({ ...selectedTask, parentTaskId: change.parentTaskId })
  }, [selectedTask, listState.tasks, handleUpdateTask])

  const handleIndentTask = useCallback(async () => {
    if (!selectedTask) return
    const change = indentTask(selectedTask, listState.tasks)
    if (!change) return
    await handleUpdateTask({ ...selectedTask, parentTaskId: change.parentTaskId })
  }, [selectedTask, listState.tasks, handleUpdateTask])

  const [showHotkeyMenu, setShowHotkeyMenu] = useState(false)
  const [showCommandPalette, setShowCommandPalette] = useState(false)

  const handleShowHotkeyMenu = useCallback(() => {
    setShowHotkeyMenu(true)
  }, [])

  const handleShowCommandPalette = useCallback(() => {
    setShowCommandPalette(true)
  }, [])

  const handleExecuteCommand = useCallback((command: any) => {
    // This is a placeholder that will be overridden in TaskManagerView
    // where we have access to all the keyboard shortcut handlers
    setShowCommandPalette(false)
  }, [])

  const handleListCopied = useCallback(async (copiedList: any) => {
    if (copiedList) {
      listState.setLists(prev => [...prev, copiedList])

      if (copiedList?.id) {
        navigationState.setSelectedListId(copiedList.id)
      }

      if (copiedList.tasks && copiedList.tasks.length > 0) {
        const tasksWithLists = copiedList.tasks.map((task: any) => {
          if (!task.lists || task.lists.length === 0) {
            return {
              ...task,
              lists: [{ id: copiedList.id, name: copiedList.name }]
            }
          }
          return task
        })

        listState.setTasks(prev => [...tasksWithLists, ...prev])

        const shouldAutoOpen = getColumnCount() >= 2
        if (shouldAutoOpen && tasksWithLists.length > 0) {
          setSelectedTaskId(tasksWithLists[0].id)
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listState.setLists, navigationState.setSelectedListId, listState.setTasks, setSelectedTaskId])

  // === RETURN ===

  return {
    // State
    tasks: listState.tasks,
    lists: listState.lists,
    publicTasks: listState.publicTasks,
    publicLists: listState.publicLists,
    collaborativePublicLists: listState.collaborativePublicLists,
    suggestedPublicLists: listState.suggestedPublicLists,
    loading: listState.loading || taskSearch.isSearching,
    isCreatingTask,
    selectedTaskId,
    isTaskPaneClosing: taskPaneState.isTaskPaneClosing,
    taskPanePosition: taskPaneState.taskPanePosition,
    setTaskPanePosition: taskPaneState.setTaskPanePosition,
    selectedTaskElement,
    selectedTaskRect,
    recentlyChangedList: navigationState.recentlyChangedList,
    showAddListModal,
    showImagePicker,
    selectedListForImagePicker,
    searchValue: newFilterState.filters.search,
    activeDragTaskId: dragDropState.activeDragTaskId,
    dragOverListId: dragDropState.dragOverListId,
    isShiftDrag: dragDropState.isShiftDrag,
    dragTargetTaskId: dragDropState.dragTargetTaskId,
    dragTargetPosition: dragDropState.dragTargetPosition,
    promoteTargetVisible: dragDropState.promoteTargetVisible,

    // Computed state
    finalTasks: listState.finalTasks,
    finalFilteredTasks,
    availableUsers,
    selectedListId: navigationState.selectedListId,
    selectedTask,
    isSessionReady,
    effectiveSession,
    isViewingFromFeatured: navigationState.isViewingFromFeatured,
    activeView: navigationState.activeView,
    settingsPage: navigationState.settingsPage,
    isSettingsActive: navigationState.isSettingsActive,
    settingsSubPage: navigationState.settingsSubPage,
    isSearchActive: navigationState.isSearchActive,
    navigateToSettings: navigateToSettingsWithClose,
    exitSettings: navigationState.exitSettings,
    closeSettingsSubPage: navigationState.closeSettingsSubPage,
    selectSearch: navigationState.selectSearch,
    exitSearch: navigationState.exitSearch,
    manualSortPreviewActive: dragDropState.manualSortPreviewActive,
    manualSortActive,

    // Count functions
    getTaskCountForListMemo,
    getSavedFilterTaskCountMemo,
    getFixedListTaskCountMemo,
    getSelectedListInfo,

    // Permission functions
    canEditListSettingsMemo: canEditListSettingsById,

    // State setters
    setSelectedListId: useCallback((listId: string, fromFeatured?: boolean) => {
      navigationState.setSelectedListId(listId, fromFeatured)
      newFilterState.setSearch('')
      // Why: depending on the specific setter identities (which are stable
      // from useState/useCallback) avoids re-creating this callback on every
      // parent render, which would cascade into every component receiving it.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [navigationState.setSelectedListId, newFilterState.setSearch]),
    setTasks: listState.setTasks,
    setLists: listState.setLists,
    setPublicTasks: listState.setPublicTasks,
    setLoading: listState.setLoading,
    setSelectedTaskId,
    setIsTaskPaneClosing: taskPaneState.setIsTaskPaneClosing,
    setSelectedTaskElement,
    setSelectedTaskRect,
    setRecentlyChangedList: navigationState.setRecentlyChangedList,
    setShowAddListModal,
    setShowImagePicker,
    setSelectedListForImagePicker,
    setSearchValue: newFilterState.setSearch,

    // Hooks and utilities
    newTaskOperations,
    newFilterState,
    taskManagerRef,
    isKeyboardScrollingRef,

    // Business logic methods
    loadData: listState.loadData,
    handleManualRefresh: listState.handleManualRefresh,
    handleTaskClick,
    handleUpdateTask,
    handleLocalUpdateTask,
    handleToggleTaskComplete,
    handleDeleteTask,
    closeTaskDetail,
    handleCreateTask,
    handleQuickCreateTask,
    handleCreateNewTask,
    handleCreateList,
    handleCopyList,
    handleCopyTask,
    handleDeleteList,
    handleUpdateList,
    handleToggleListFavorite,
    handleSaveListFilters,
    handleLeaveList,

    // Image picker handlers
    handleListImageClick,
    handleImagePickerSelect,
    handleImagePickerCancel,

    // Keyboard shortcut handlers
    handleSelectNextTask,
    handleSelectPreviousTask,
    handleExtendSelection,
    handleClearSelection,
    handleDeleteSelection,
    bulkSelectedIds: bulkSelection.selectedIds,
    bulkDeleteDialog: bulkActions.deleteDialog,
    handleToggleTaskPanel,
    handleCycleListFilters,
    handleJumpToDate,
    handleNewTask,
    handleCompleteTask,
    completionConfirmationDialog,
    handlePostponeTask,
    handleRemoveDueDate,
    handleSetPriority,
    handleMakeDueDateEarlier,
    handleMakeDueDateLater,
    handleEditTaskLists,
    handleEditTaskTitle,
    handleEditTaskDescription,
    handleAddTaskComment,
    handleAssignToNoOne,
    handleOutdentTask,
    handleIndentTask,
    handleShowHotkeyMenu,
    handleShowCommandPalette,
    handleTaskDragHover: dragDropState.handleTaskDragHover,
    handleTaskDragLeaveTask: dragDropState.handleTaskDragLeaveTask,
    handleTaskDragHoverEnd: dragDropState.handleTaskDragHoverEnd,
    handleTaskDragStart: dragDropState.handleTaskDragStart,
    handleTaskDragEnd: dragDropState.handleTaskDragEnd,
    handleTaskDropOnPromoteTarget: dragDropState.handleTaskDropOnPromoteTarget,
    handleListDragEnter: dragDropState.handleListDragEnter,
    handleListDragLeave: dragDropState.handleListDragLeave,
    handleListDragOver: dragDropState.handleListDragOver,
    handleTaskDropOnList: dragDropState.handleTaskDropOnList,

    // Hotkey menu state
    showHotkeyMenu,
    setShowHotkeyMenu,

    // Command palette state
    showCommandPalette,
    setShowCommandPalette,
    handleExecuteCommand,

    // Public list handlers
    handleListCopied,
  }
}
