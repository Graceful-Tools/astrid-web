import { useState, useEffect, useMemo, useRef, useCallback } from "react"
import { applyUpdateEvent, taskFromCreatedEvent, taskFromUpdateEvent } from "./sse-task-update"
import { useToast } from "@/hooks/use-toast"
import { forgetLoads, forgetOtherLists, hasLoaded, setFirstLoad, type FirstLoadPhase } from "@/hooks/use-first-load"
import { useTranslations } from "@/lib/i18n/client"
import { fillMessage } from "@/components/shared/RichMessage"
import { useTaskSSEEvents, useSSESubscription } from "@/hooks/use-sse-subscription"
import { SSEManager } from "@/lib/sse-manager"
import { createRefreshScheduler, type RefreshScheduler } from "@/lib/refresh-scheduler"
import { apiGet } from "@/lib/api"
import { seedFromCache, type SeededCursors } from "./load-from-cache"
import { fetchSyncPayload } from "./sync-fetch"
import { addNewTask, mergeTasks, mergeLists } from "./merge-tasks"
import { fetchListTasks, mergeListTasks } from "./list-scoped-fetch"
import { createLiveChanges } from "./live-changes"
import { foreignListIdFor, keepListRows } from "@/lib/task-list-scope"
import { useTaskDetailHydration } from "./useTaskDetailHydration"
import { preloadUserAvatars } from "@/lib/image-cache"
import { browserListPermissionsState, subscribeBrowserListPermissions } from "@/lib/core-rules/browser"
import type { Task, TaskList } from "@/types/task"

// Stable event type arrays to prevent re-subscriptions
const LIST_EVENT_TYPES = [
  'list_created',
  'list_updated',
  'list_deleted',
  'list_member_added',
  'list_member_removed',
  'list_admin_role_granted',
  'list_member_role_changed',
  'project_member_added',
  'project_member_updated',
  'project_member_removed'
] as const

/**
 * How long simultaneous "the data might be stale" signals collapse for. Also
 * the old standalone SSE-reconnect debounce, kept at its original value.
 */
const REFRESH_DEBOUNCE_MS = 2000

/** A tab regaining focus is worth at most one reload a minute. */
const TAB_REFRESH_MIN_INTERVAL_MS = 60000

/**
 * A reconnect is a catch-up on events missed while the stream was down, so it
 * is not held for the tab window — only for the coalescing debounce.
 */
const RECONNECT_REFRESH_MIN_INTERVAL_MS = 2000

/**
 * Who a membership event is actually about.
 *
 * The two routes that broadcast these send different shapes for the same event
 * type: legacy `/api/lists/[id]/members` sends `newMemberId` (and `memberId` for
 * a role change), while `/api/v1/lists/[id]/members` sends `member: { id }`.
 * Reading only one of them is how a v1-originated add reached the client with
 * nothing it could recognise (task ed1d85ba).
 */
function affectedMemberId(data: any): string | null {
  return (
    data?.newMemberId ??
    data?.removedMemberId ??
    data?.memberId ??
    data?.member?.id ??
    null
  )
}

export interface UseTaskListStateProps {
  effectiveSession: any
  selectedListId: string
  setSelectedListId: (id: string, fromFeatured?: boolean) => void
  setSelectedTaskId: (id: string) => void
  selectedTaskId: string
}

export interface UseTaskListStateReturn {
  // State
  tasks: Task[]
  lists: TaskList[]
  publicLists: TaskList[]
  collaborativePublicLists: TaskList[]
  suggestedPublicLists: TaskList[]
  loading: boolean

  // State setters
  setTasks: React.Dispatch<React.SetStateAction<Task[]>>
  setLists: React.Dispatch<React.SetStateAction<TaskList[]>>
  setLoading: React.Dispatch<React.SetStateAction<boolean>>

  // Methods
  loadData: () => Promise<void>
  handleManualRefresh: () => Promise<void>

  // Derived state
  finalTasks: Task[]
  currentUserId: string | null
}

export function useTaskListState({
  effectiveSession,
  selectedListId,
  setSelectedListId,
  setSelectedTaskId,
  selectedTaskId
}: UseTaskListStateProps): UseTaskListStateReturn {
  const { toast } = useToast()

  // Core state
  const [tasks, setTasks] = useState<Task[]>([])
  const [lists, setLists] = useState<TaskList[]>([])
  const [publicLists, setPublicLists] = useState<TaskList[]>([])
  const [loading, setLoading] = useState(true)
  // Live events change the rows through these, so a read under way does not undo them (ADEV-1607).
  const [liveTasks] = useState(() => createLiveChanges<Task>(setTasks))
  const [liveLists] = useState(() => createLiveChanges<TaskList>(setLists))
  // Bumped when a loadData finishes. The viewed foreign list is re-read after
  // every reconcile, and not before the first: until then `lists` cannot say
  // whether the selected list is one of the user's own (AWTD-1451).
  const [syncGeneration, setSyncGeneration] = useState(0)

  // The detail pane renders the LIST row, and the list read carries neither the
  // attachments and secure files nor the blockers, field values and next
  // occurrences the single-task route does. Opening a task reads it once and
  // folds the full shape into this state (AWTD-1242). Here rather than in the
  // controller because this hook is what owns `tasks`.
  const selectedTaskLoaded = useMemo(
    () => !!selectedTaskId && tasks.some(task => task.id === selectedTaskId),
    [selectedTaskId, tasks],
  )
  useTaskDetailHydration({ selectedTaskId, selectedTaskLoaded, setTasks })

  // Rows saved before reads named the assigner (ADEV-1747). If it fails, the next sync tries again.
  useEffect(() => {
    if (syncGeneration > 0) import("./fill-assigners").then(m => m.fillSavedAssigners(setTasks)).catch(() => undefined)
  }, [syncGeneration])

  // The permission rules can arrive after the app is drawn, on reconnect (ADEV-1606). Whatever
  // remembers an answer about a list keys it on the lists, so new copies make all of it ask again.
  useEffect(() => subscribeBrowserListPermissions(() => {
    if (browserListPermissionsState() !== 'ready') return
    const copies = (prev: TaskList[]) => prev.map(list => ({ ...list }))
    setLists(copies)
    setPublicLists(copies)
  }), [])

  // Current user ID
  const currentUserId = useMemo(() => effectiveSession?.user?.id || null, [effectiveSession?.user?.id])

  // Split public lists by type
  const collaborativePublicLists = useMemo(() =>
    publicLists.filter(list => list.publicListType === 'collaborative'),
    [publicLists]
  )
  const suggestedPublicLists = useMemo(() =>
    publicLists.filter(list => list.publicListType === 'copy_only' || !list.publicListType),
    [publicLists]
  )

  // Derived state
  const finalTasks = useMemo(() => {
    return [...tasks]
  }, [tasks])

  // A public/featured list the user does not belong to: its tasks come from
  // `?listId=`, not the global read (AWTD-1451 step 1).
  const foreignListId = useMemo(
    () => (syncGeneration > 0 ? foreignListIdFor(selectedListId, lists) : null),
    [syncGeneration, selectedListId, lists],
  )
  const foreignListIdRef = useRef<string | null>(foreignListId)
  useEffect(() => {
    foreignListIdRef.current = foreignListId
  }, [foreignListId])

  // Refs for stable access in SSE callbacks
  const selectedListIdRef = useRef(selectedListId)
  const setSelectedListIdRef = useRef(setSelectedListId)
  const loadDataRef = useRef<(() => Promise<void>) | undefined>(undefined)
  const toastRef = useRef(toast)
  // `t` is a new function on every render; the loaders below are stable
  // callbacks, so they read it through a ref rather than depend on it.
  const { t } = useTranslations()
  const tRef = useRef(t)
  useEffect(() => { tRef.current = t })

  // Has a load, or saved data, filled this account's screen since the app opened? Until one has,
  // an empty screen says loading or couldn't-load, never "all caught up" (ADEV-1328).
  const hasLoadedRef = useRef(false)
  const loadedAccountRef = useRef<string | null>(null)
  // How far the rows on THIS page are synced. The cursor in IndexedDB is the background sync's: it
  // moves when the cache gets a change, and a page asking from there never hears of it (ADEV-1602).
  const pageCursorsRef = useRef<SeededCursors>({})
  // An account load ends by re-reading the viewed foreign list, so one still owed covers both; with
  // the account loaded, only that list needs another go (ADEV-1330).
  const retryFirstLoad = useRef(() => {
    if (hasLoadedRef.current) setSyncGeneration(generation => generation + 1)
    else void loadDataRef.current?.()
  })
  const reportFirstLoad = useCallback((phase: FirstLoadPhase) => {
    if (phase === 'ready') hasLoadedRef.current = true
    setFirstLoad(hasLoadedRef.current ? 'ready' : phase, retryFirstLoad.current)
  }, [])

  // One scheduler for the whole hook, kept for the life of the mount. It
  // reaches loadData through the ref, so it never has to be rebuilt when
  // loadData is (task ed1d85ba).
  //
  // Built during RENDER, not in the effect that arms the listeners: the mount
  // load runs from an earlier effect, and a scheduler that did not exist yet
  // could not be told the load had started — which let an alt-tab seconds later
  // schedule a second, concurrent one.
  const refreshSchedulerRef = useRef<RefreshScheduler | null>(null)
  if (!refreshSchedulerRef.current) {
    refreshSchedulerRef.current = createRefreshScheduler(
      () => loadDataRef.current?.() ?? Promise.resolve(),
      { debounceMs: REFRESH_DEBOUNCE_MS },
    )
  }
  const refreshScheduler: RefreshScheduler = refreshSchedulerRef.current

  // Load data function
  const loadData = useCallback(async () => {
    // Claimed at the START, not only on completion. loadData has no re-entrancy
    // guard of its own, and the mount load is in flight for as long as four
    // round trips take — long enough for an alt-tab to schedule a second,
    // concurrent one racing the first over the same sync cursors. The handlers
    // this replaced took the same precaution by seeding lastFetchTime up front.
    refreshSchedulerRef.current?.notifyRan()
    reportFirstLoad('loading')
    const taskRead = liveTasks.startRead()
    const listRead = liveLists.startRead()
    try {
      // Paint from IndexedDB first. The offline layer and DataSyncManager
      // already keep this populated; the render path simply never read it, so
      // every visit waited on a full download (~1.9 MB of tasks in production).
      const seeded = await seedFromCache()
      if (seeded.tasksKnown) reportFirstLoad('ready')
      // Until the page has a cursor it takes the saved rows and theirs together. Rows already on
      // screen came from live events, so they win.
      if (!pageCursorsRef.current.task) {
        setTasks(prev => mergeTasks(seeded.tasks, prev, { isDelta: true, deletedIds: [] }))
        pageCursorsRef.current.task = seeded.cursors?.task
      }
      if (!pageCursorsRef.current.list) {
        setLists(prev => mergeLists(seeded.lists, prev, { isDelta: true, deletedIds: [] }))
        pageCursorsRef.current.list = seeded.cursors?.list
      }
      if (seeded.hasData) {
        setLoading(false)
      } else {
        setLoading(true)
        // Only announce loading when there is genuinely nothing to show.
        toast({
          title: tRef.current('messages.loadingYourData'),
          description: tRef.current('messages.loadingYourDataDescription'),
          duration: 2000,
        })
      }

      // Reconcile against the server: a delta since this page's own cursors,
      // with `deletedIds` so it can be merged safely, or everything when there
      // is none (cold start).
      // Tasks and lists come from v1 through fetchSyncPayload, which pages —
      // v1 caps /api/v1/tasks at 100 rows and a plain swap would silently hand
      // every user their first 100 tasks. The public endpoints have no v1
      // successor yet, so they stay as they are. (641a7615 step 3)
      //
      // apiGet is threaded in rather than bypassed: it carries the offline
      // handling and cache invalidation that a bare fetch would drop.
      const cursors = { ...pageCursorsRef.current }
      const [syncPayload, publicListsResponse] = await Promise.all([
        fetchSyncPayload({ cursors, fetchImpl: ((url: string) => apiGet(String(url))) as unknown as typeof fetch }),
        apiGet("/api/v1/public/lists?limit=10"),
      ])

      const publicListsData = await publicListsResponse.json()

      const tasksArray = syncPayload.tasks as Task[]
      const listsArray = syncPayload.lists as TaskList[]

      // A full response IS the truth; a delta is a patch. Conflating them would
      // wipe every task the delta did not mention (see merge-tasks.ts).
      const tasksIsDelta = syncPayload.tasksIsDelta
      const listsIsDelta = syncPayload.listsIsDelta
      const deletedTaskIds: string[] = syncPayload.deletedTaskIds
      const deletedListIds: string[] = syncPayload.deletedListIds

      if (!tasksIsDelta) forgetOtherLists(foreignListIdRef.current)
      setTasks(prev => {
        const merged = mergeTasks(prev, tasksArray, {
          isDelta: tasksIsDelta,
          deletedIds: deletedTaskIds,
        })
        // A full response is the truth for the user's OWN tasks; the viewed
        // foreign list's rows come from its own read (AWTD-1451).
        return taskRead.replay(tasksIsDelta ? merged : keepListRows(prev, merged, foreignListIdRef.current))
      })

      setLists(prev => listRead.replay(mergeLists(prev, listsArray, {
        isDelta: listsIsDelta,
        deletedIds: deletedListIds,
      })))

      // A full read is complete by itself. A delta only fills the gap from its own start, so if another
      // load has replaced the rows meanwhile, that load's cursor stands.
      const { next } = syncPayload
      const page = pageCursorsRef.current
      if (next?.task && (!tasksIsDelta || page.task === cursors.task)) page.task = next.task
      if (next?.list && (!listsIsDelta || page.list === cursors.list)) page.list = next.list

      setPublicLists(publicListsData.lists || [])
      reportFirstLoad('ready')

      // Preload user avatars for fast rendering
      const allUsers: Array<{ image?: string | null }> = []
      listsArray.forEach((list: TaskList) => {
        if (list.owner) allUsers.push(list.owner)
        list.listMembers?.forEach(lm => {
          if (lm.user) allUsers.push(lm.user)
        })
      })
      tasksArray.forEach((task: Task) => {
        if (task.assignee) allUsers.push(task.assignee)
        if (task.creator) allUsers.push(task.creator)
      })
      preloadUserAvatars(allUsers)

    } catch (error) {
      console.error("[useTaskListState] Error loading data:", error)
      reportFirstLoad('failed')
      toast({
        title: tRef.current('messages.error'),
        description: tRef.current('messages.loadDataFailed'),
        variant: "destructive",
        duration: 1500,
      })
    } finally {
      taskRead.done()
      listRead.done()
      setLoading(false)
      setSyncGeneration(generation => generation + 1)
      // Mount and manual refresh call loadData directly. Measuring the minimum
      // intervals from every load, not only the scheduled ones, is what stops
      // an alt-tab seconds after the page loads from paying for a second one.
      refreshSchedulerRef.current?.notifyRan()
    }
  }, [toast, reportFirstLoad, liveTasks, liveLists])

  // Read the viewed foreign list by `?listId=` on open and after every
  // reconcile (AWTD-1451). A response for a list no longer selected is dropped.
  useEffect(() => {
    if (!foreignListId) return
    let cancelled = false
    const read = liveTasks.startRead()
    fetchListTasks(foreignListId, {
      fetchImpl: ((url: string) => apiGet(String(url))) as unknown as typeof fetch,
      useSaved: !hasLoaded(foreignListId),
    })
      .then(fetched => {
        if (cancelled) return
        setTasks(prev => read.replay(mergeListTasks(prev, foreignListId, fetched)))
        setFirstLoad('ready', retryFirstLoad.current, foreignListId)
      })
      .catch(error => {
        // The view keeps what it has, from an earlier read or the global one,
        // and if that is nothing it says so (ADEV-1330).
        console.error("[useTaskListState] Error loading list tasks:", error)
        if (!cancelled) setFirstLoad('failed', retryFirstLoad.current, foreignListId)
      })
      .finally(read.done)
    return () => { cancelled = true }
  }, [foreignListId, syncGeneration, liveTasks])

  // Update loadDataRef when loadData changes
  useEffect(() => {
    loadDataRef.current = loadData
  }, [loadData])

  // Manual refresh method with user feedback
  const handleManualRefresh = useCallback(async () => {
    if (loading) return // Don't allow concurrent refreshes

    try {
      if (process.env.NODE_ENV === 'development') {
        console.log('[useTaskListState] Manual refresh triggered by user')
      }

      await loadData()

      toast({
        title: tRef.current('messages.refreshed'),
        description: tRef.current('messages.refreshedDescription'),
        duration: 2000,
      })
    } catch (error) {
      console.error("[useTaskListState] Manual refresh error:", error)
      toast({
        title: tRef.current('messages.refreshFailed'),
        description: tRef.current('messages.refreshFailedDescription'),
        variant: "destructive",
        duration: 3000,
      })
    }
  }, [loading, loadData, toast])

  // Update refs when values change
  useEffect(() => {
    selectedListIdRef.current = selectedListId
    setSelectedListIdRef.current = setSelectedListId
    toastRef.current = toast
  }, [selectedListId, setSelectedListId, toast])

  // Load data when session is ready.
  //
  // Keyed on currentUserId, NOT on effectiveSession?.user: next-auth hands back
  // a fresh object on every session refresh, so an unchanged identity produced a
  // new reference, re-ran this effect and cost a full reload — four network
  // round trips (task ed1d85ba).
  useEffect(() => {
    if (currentUserId) {
      if (loadedAccountRef.current !== currentUserId) {
        hasLoadedRef.current = false
        pageCursorsRef.current = {}
        forgetLoads()
      }
      loadedAccountRef.current = currentUserId
      loadData()
    }
  }, [currentUserId, loadData])

  // Every "the data might be stale" signal goes through ONE scheduler.
  //
  // These used to be two independent effects: a visibilitychange + focus pair
  // sharing a 60s `lastFetchTime` throttle, and an SSE-reconnect handler on its
  // own 2s debounce with no throttle. Neither knew about the other, so the most
  // ordinary sequence in the app was the expensive one — a tab sits in the
  // background long enough for the browser to kill the EventSource, the user
  // comes back, visibilitychange runs a full loadData, and ~2s later the
  // reconnected stream runs a second one. loadData is four round trips, so
  // returning to a tab cost eight (task ed1d85ba).
  //
  // The scheduler coalesces them, keeps each reason's own minimum interval, and
  // will not overlap two runs. Requests inside a minimum interval are now
  // deferred to the end of it rather than dropped.
  useEffect(() => {
    if (!currentUserId) return

    const scheduler = refreshScheduler

    const handleVisibilityChange = () => {
      // visibilitychange fires on hide as well; only a return is a reason.
      if (document.hidden) return
      scheduler.request('visibility', { minIntervalMs: TAB_REFRESH_MIN_INTERVAL_MS })
    }

    const handleFocus = () => {
      scheduler.request('focus', { minIntervalMs: TAB_REFRESH_MIN_INTERVAL_MS })
    }

    const unsubscribe = SSEManager.onReconnection(() => {
      scheduler.request('sse-reconnect', { minIntervalMs: RECONNECT_REFRESH_MIN_INTERVAL_MS })
    })

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('focus', handleFocus)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('focus', handleFocus)
      unsubscribe()
      scheduler.cancel()
    }
    // loadData is reached through loadDataRef, so rebuilding it no longer tears
    // down and re-arms these listeners.
  }, [currentUserId, refreshScheduler])

  // Memoized SSE event handlers
  const handleTaskCreated = useCallback((event: any) => {
    if (process.env.NODE_ENV === 'development') {
      console.log('[useTaskListState] SSE: Task created', event)
    }
    const task = taskFromCreatedEvent(event)
    if (!task) return
    liveTasks.apply(prev => {
      if (prev.some(t => t.id === task.id)) {
        return prev
      }
      return addNewTask(prev, task)
    })
  }, [liveTasks])

  // Dedup ref for rapid-fire task_updated events
  const lastTaskUpdateRef = useRef<Map<string, { at: number; payload: string }>>(new Map())

  const handleTaskUpdated = useCallback((event: any) => {
    const taskData = taskFromUpdateEvent(event)
    if (!taskData) return

    // Dedup: skip only an event identical to the one just applied (ADEV-301).
    // A distinct change to the same task inside the window must still land.
    const now = Date.now()
    const payload = JSON.stringify(taskData)
    const last = lastTaskUpdateRef.current.get(taskData.id)
    if (last && last.payload === payload && now - last.at < 500) {
      return
    }
    lastTaskUpdateRef.current.set(taskData.id, { at: now, payload })

    if (process.env.NODE_ENV === 'development') {
      console.log('[useTaskListState] SSE: Task updated', event)
    }
    liveTasks.apply(prev => applyUpdateEvent(prev, event))
  }, [liveTasks])

  const handleTaskDeleted = useCallback((taskId: string) => {
    if (process.env.NODE_ENV === 'development') {
      console.log('[useTaskListState] SSE: Task deleted', taskId)
    }
    liveTasks.apply(prev => prev.filter(task => task.id !== taskId))
    if (selectedTaskId === taskId) {
      setSelectedTaskId("")
    }
  }, [selectedTaskId, setSelectedTaskId, liveTasks])

  const handleCommentCreated = useCallback((data: any) => {
    const eventData = data?.data || data
    if (!eventData) {
      console.error('[useTaskListState] Comment created event missing data:', data)
      return
    }

    const { taskId, comment } = eventData
    if (!taskId || !comment) {
      console.error('[useTaskListState] Comment created event missing taskId or comment:', eventData)
      return
    }

    if (process.env.NODE_ENV === 'development') {
      console.log('[useTaskListState] SSE: Comment created on task', taskId, comment)
    }
    liveTasks.apply(prev => prev.map(task => {
      if (task.id === taskId) {
        const existingComments = task.comments || []
        const commentExists = existingComments.some(c => c.id === comment.id)
        if (!commentExists) {
          return {
            ...task,
            comments: [...existingComments, comment]
          }
        }
      }
      return task
    }))
  }, [liveTasks])

  // SSE subscriptions for real-time updates
  useTaskSSEEvents({
    onTaskCreated: handleTaskCreated,
    onTaskUpdated: handleTaskUpdated,
    onTaskDeleted: handleTaskDeleted,
    onCommentCreated: handleCommentCreated,
  }, {
    enabled: !!effectiveSession?.user,
    componentName: 'useTaskListState'
  })

  // Memoized list event handler
  const handleListEvents = useCallback((event: any) => {
    switch (event.type) {
      case 'list_created':
        if (process.env.NODE_ENV === 'development') {
          console.log('[useTaskListState] SSE: List created', event.data)
        }
        liveLists.apply(prev => {
          if (prev.some(list => list.id === event.data.id)) {
            return prev
          }
          return [...prev, event.data]
        })
        break

      case 'list_updated':
        if (process.env.NODE_ENV === 'development') {
          console.log('[useTaskListState] SSE: List updated', event.data)
        }
        liveLists.apply(prev => prev.map(list => {
          if (list.id !== event.data.id) return list
          // Preserve per-user favorite state — SSE broadcasts shared list
          // properties only; isFavorite/favoriteOrder are per-user
          const { isFavorite, favoriteOrder, ...sharedData } = event.data
          return { ...list, ...sharedData }
        }))
        break

      case 'list_deleted':
        if (process.env.NODE_ENV === 'development') {
          console.log('[useTaskListState] SSE: List deleted', event.data)
        }
        liveLists.apply(prev => prev.filter(list => list.id !== event.data.id))
        if (selectedListIdRef.current === event.data.id) {
          setSelectedListIdRef.current("my-tasks")
        }
        break

      case 'list_admin_role_granted':
      case 'list_member_role_changed':
        if (process.env.NODE_ENV === 'development') {
          console.log('[useTaskListState] SSE: Member role changed', event)
        }

        // Broadcast to EVERY member, but only the affected member's own
        // permissions changed — for anyone else this is a full four-request
        // re-sync that alters nothing they can see.
        if (affectedMemberId(event.data) === currentUserId && loadDataRef.current) {
          loadDataRef.current()
        }

        if (toastRef.current && affectedMemberId(event.data) === currentUserId) {
          const isPromotion = event.data.newRole === 'admin'
          const translate = tRef.current
          // A role this build has no word for is shown as the server sent it.
          const roleKey = `lists.membersManager.roles.${event.data.newRole}`
          const role = translate(roleKey) === roleKey ? String(event.data.newRole) : translate(roleKey)
          toastRef.current({
            title: translate(isPromotion ? 'lists.memberEvents.adminGrantedTitle' : 'lists.memberEvents.roleChangedTitle'),
            description: isPromotion
              ? fillMessage(translate('lists.memberEvents.adminGrantedDescription'), { list: String(event.data.listName) })
              : fillMessage(translate('lists.memberEvents.roleChangedDescription'), { list: String(event.data.listName), role })
          })
        }
        break

      case 'list_member_added':
        if (process.env.NODE_ENV === 'development') {
          console.log('[useTaskListState] SSE: Member added to list', event.data)
        }

        // Also broadcast to every member, so adding five people used to cost
        // five full reloads for everyone already in the list. Only the person
        // added gains a list they could not see before.
        if (affectedMemberId(event.data) === currentUserId) {
          // A project brings all its lists at once, one event each: one reload, and no toast per list.
          if (event.data.viaProject) {
            refreshScheduler.request('via-project')
            break
          }

          if (loadDataRef.current) {
            loadDataRef.current()
          }

          // Gated for the same reason the reload is: unconditional, this told
          // every existing member that THEY had just been added.
          if (toastRef.current && event.data.listName) {
            toastRef.current({
              title: tRef.current('lists.memberEvents.addedTitle'),
              description: fillMessage(tRef.current('lists.memberEvents.addedDescription'), {
                inviter: String(event.data.inviterName),
                list: String(event.data.listName),
              })
            })
          }
        }
        break

      case 'list_member_removed':
        if (process.env.NODE_ENV === 'development') {
          console.log('[useTaskListState] SSE: Removed from list', event.data)
        }

        // Gated for the same reason list_member_added above is: this event goes
        // to EVERY member so their rosters update, but only one person was
        // removed. Ungated, removing anyone dropped the list out of every
        // member's sidebar and told them all "You were removed" — and through
        // v1, which sent no listName, told them so about "undefined".
        // (Epic 9dedd8aa.)
        if (affectedMemberId(event.data) === currentUserId) {
          liveLists.apply(prev => prev.filter(list => list.id !== event.data.listId))

          if (selectedListIdRef.current === event.data.listId) {
            setSelectedListIdRef.current("my-tasks")
          }

          if (toastRef.current && event.data.listName && !event.data.viaProject) {
            toastRef.current({
              title: tRef.current('lists.memberEvents.removedTitle'),
              description: fillMessage(tRef.current('lists.memberEvents.removedDescription'), { list: String(event.data.listName) })
            })
          }
        }
        break

      // Who is in a project is who may be assigned on its lists, and what each may change (ADEV-1581).
      case 'project_member_added':
      case 'project_member_updated':
      case 'project_member_removed':
        refreshScheduler.request('project-people')
        break
    }
  }, [currentUserId, refreshScheduler, liveLists])

  // Additional SSE subscriptions for list events
  useSSESubscription(LIST_EVENT_TYPES, handleListEvents, {
    enabled: !!effectiveSession?.user,
    componentName: 'useTaskListState-Lists'
  })

  return {
    // State
    tasks,
    lists,
    publicLists,
    collaborativePublicLists,
    suggestedPublicLists,
    loading,

    // State setters
    setTasks,
    setLists,
    setLoading,

    // Methods
    loadData,
    handleManualRefresh,

    // Derived state
    finalTasks,
    currentUserId
  }
}
