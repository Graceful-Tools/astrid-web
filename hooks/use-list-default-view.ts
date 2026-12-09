"use client"

/**
 * A list's default view, on the web client (ADEV-694, ADEV-697).
 *
 * An owner or admin makes their current view the default for everyone ('set'), and anyone returns
 * to it ('return'). Neither goes through the controller's handleUpdateList, which PUTs the whole
 * list and so would write the caller's own row again, the opposite of what these two just did.
 *
 * The handler reaches the Sort & Filters panel through hooks/list-default-view-context.ts.
 */

import { useCallback } from "react"
import type { ListDefaultViewAction } from "@/hooks/list-default-view-context"
import { apiPut } from "@/lib/api"
import { unwrapList } from "@/lib/v1-response"
import { returnToDefaultViewBody, setDefaultViewBody } from "@/lib/list-default-view"
import type { TaskList } from "@/types/task"

interface Args {
  signedIn: boolean
  lists: TaskList[]
  setLists: (update: (prev: TaskList[]) => TaskList[]) => void
  reload: () => Promise<unknown>
  toast: (options: { title: string; description: string; variant?: "destructive"; duration?: number }) => unknown
}

export function useListDefaultView({ signedIn, lists, setLists, reload, toast }: Args): ListDefaultViewAction {
  return useCallback(async (listId, action) => {
    const list = lists.find(l => l.id === listId)
    if (!signedIn || !list) return
    const response = await apiPut(
      `/api/v1/lists/${listId}`,
      action === 'set' ? setDefaultViewBody(list) : returnToDefaultViewBody(),
    ).catch(() => null)
    const payload = response?.ok ? await response.json() : null
    // Offline the write is queued and answered with { queued: true }: pending, not failed.
    if (payload?.queued === true) return
    const result = payload ? unwrapList<TaskList>(payload) : null
    if (result) return setLists(prev => prev.map(l => (l.id === result.id ? result : l)))
    await reload()
    toast({ title: "Error", description: "Failed to update the list's default view.", variant: "destructive" })
  }, [signedIn, lists, setLists, reload, toast])
}
