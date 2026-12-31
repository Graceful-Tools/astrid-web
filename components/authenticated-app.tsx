"use client"

import { useEffect } from "react"
import { TaskManager } from "@/components/TaskManager"
import { useSession } from "next-auth/react"
import { useRouter } from "next/navigation"
import { offlineDB } from "@/lib/offline-db"
import { signInHrefForCurrentPage } from "@/lib/sign-in-href"
import { applyIPadKeyboardViewport, trackIPadKeyboardInset } from "@/lib/ipad-keyboard-viewport"
import { useListPermissionsState } from "@/hooks/useBrowserCoreRules"
import dynamic from "next/dynamic"
import { loadWhenOnline } from "@/lib/load-when-online"

// Only shown in the rare "unavailable" state, so it costs no route first-load JavaScript (ADEV-304).
const ListPermissionsUnavailableNotice = dynamic(
  () => loadWhenOnline(() => import("@/components/list-permissions-unavailable-notice")).then((m) => m.ListPermissionsUnavailableNotice),
  { ssr: false },
)

interface AuthenticatedAppProps {
  initialSelectedListId?: string
  initialSelectedTaskId?: string
  initialSettingsPage?: string
  listMetadata?: any
  taskMetadata?: any
}

export function AuthenticatedApp({
  initialSelectedListId,
  initialSelectedTaskId,
  initialSettingsPage,
  listMetadata,
  taskMetadata
}: AuthenticatedAppProps = {}) {
  const { data: session, status } = useSession()
  const router = useRouter()
  // astrid-core answers every list-permission question, in the browser too (ADEV-304). Its door
  // starts loading now, alongside the session, and the shell waits for it: drawn earlier, every
  // edit, share and delete affordance would be a refusal that only means "not loaded yet".
  const permissions = useListPermissionsState()

  // Clear cached server data on page load to force a fresh fetch. Not while
  // offline: the cache is all the app has then (AWTD-1417).
  useEffect(() => {
    const clearIndexedDBOnLoad = async () => {
      try {
        await offlineDB.clearOnPageLoad()
        if (process.env.NODE_ENV === "development") {
          console.log("[IndexedDB] Cache cleared on page load")
        }
      } catch (error) {
        console.error("[IndexedDB] Error clearing cache on load:", error)
      }
    }

    clearIndexedDBOnLoad()
  }, []) // Run once on mount

  useEffect(() => {
    applyIPadKeyboardViewport()
    // The shell shrinks to what the keyboard leaves, so the page never scrolls (ADEV-1177).
    return trackIPadKeyboardInset() ?? undefined
  }, [])

  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace(signInHrefForCurrentPage())
    }
  }, [status, router])

  if (status === "loading" || !session || permissions === "pending") {
    // App shell skeleton — matches real layout so transition is smooth
    return (
      <div className="min-h-screen theme-bg-primary flex">
        <div className="w-64 border-r theme-border hidden md:block p-4">
          <div className="h-8 w-32 bg-theme-tertiary rounded animate-pulse mb-6" />
          <div className="space-y-3">
            <div className="h-6 w-full bg-theme-tertiary rounded animate-pulse" />
            <div className="h-6 w-3/4 bg-theme-tertiary rounded animate-pulse" />
            <div className="h-6 w-5/6 bg-theme-tertiary rounded animate-pulse" />
          </div>
        </div>
        <div className="flex-1 p-6">
          <div className="h-8 w-48 bg-theme-tertiary rounded animate-pulse mb-6" />
          <div className="space-y-4">
            <div className="h-12 w-full bg-theme-tertiary rounded animate-pulse" />
            <div className="h-12 w-full bg-theme-tertiary rounded animate-pulse" />
            <div className="h-12 w-3/4 bg-theme-tertiary rounded animate-pulse" />
          </div>
        </div>
      </div>
    )
  }

  // Removed excessive logging - only log on mount, not every render
  return (
    <>
      {permissions === "unavailable" && <ListPermissionsUnavailableNotice />}
      <TaskManager
        initialSelectedListId={initialSelectedListId}
        initialSelectedTaskId={initialSelectedTaskId}
        initialSettingsPage={initialSettingsPage}
        listMetadata={listMetadata}
        taskMetadata={taskMetadata}
      />
    </>
  )
}
