"use client"

export const dynamic = 'force-dynamic'

import { useParams, useRouter, useSearchParams } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { shareListBoardStates } from "@/lib/list-board-states"
import { unwrapList } from "@/lib/v1-response"
import { useSession } from "next-auth/react"
import { AuthenticatedApp } from "@/components/authenticated-app"
import { LoadingScreen } from "@/components/loading-screen"
import { createLogger } from '@/lib/logger'
import { signInHrefForCurrentPage } from '@/lib/sign-in-href'
import { useTranslations } from '@/lib/i18n/client'
import { MessagesLinkContext } from '@/hooks/messages-link-context'
import { MESSAGES_PARAM } from '@/lib/messages-link'

const log = createLogger('[locale].lists.[listId].page.tsx')


export default function ListsPage() {
  const { t } = useTranslations()
  const { data: session, status } = useSession()
  const params = useParams<{ listId?: string }>()
  const searchParams = useSearchParams()
  const router = useRouter()
  const listId = typeof params?.listId === "string" ? params.listId : ""
  const taskId = searchParams?.get('task') ?? null // Use query param for task: /lists/123?task=456

  const [listData, setListData] = useState(null)
  const [loading, setLoading] = useState(true)
  // An i18n key, translated when shown: the effect below does not depend on the language.
  const [error, setError] = useState<string | null>(null)
  // Read by the 404/403 fallback, not a dependency: opening a task must not
  // fetch the list again. Offline, that refetch failed and replaced the whole
  // app with the error screen (AWTD-1417).
  const taskIdRef = useRef(taskId)
  taskIdRef.current = taskId

  const userId = session?.user?.id

  useEffect(() => {
    const fetchList = async () => {
      if (!userId || !listId) return
      const taskId = taskIdRef.current

      try {
        const response = await fetch(`/api/v1/lists/${listId}`)
        if (!response.ok) {
          const missing = response.status === 404
          if (missing || response.status === 403) {
            // With a taskId, fall back to My Tasks: the task might still be accessible if it was
            // shared directly or is in other lists.
            if (taskId) {
              log.info({ taskId, status: response.status }, 'List unavailable, opening the task in My Tasks')
              router.replace(`/?task=${taskId}`)
              return
            }
            setError(missing ? "errorPages.listNotFound" : "errorPages.listAccessDenied")
          } else if (!navigator.onLine) {
            // The service worker's offline answer. The app runs from its
            // cache, so keep it rather than the error screen (AWTD-1417).
            log.info({ status: response.status }, 'Offline: list not refreshed, using cached data')
          } else {
            setError("errorPages.listLoadFailed")
          }
          return
        }

        // GET /api/v1/lists/:id returns { list, meta }. TaskManager compares
        // listMetadata.id, so the envelope matched nothing (AWTD-1426).
        const list = unwrapList(await response.json())
        shareListBoardStates(list)
        setListData(list)
      } catch (err) {
        if (!navigator.onLine) {
          log.info('Offline: list not refreshed, using cached data')
          return
        }
        setError("errorPages.listLoadFailed")
        log.error({ err: err }, "Error fetching list:")
      } finally {
        setLoading(false)
      }
    }

    if (status === "authenticated") {
      fetchList()
    } else if (status === "unauthenticated") {
      router.replace(signInHrefForCurrentPage())
    }
  }, [userId, listId, status, router])

  if (status === "loading" || loading) {
    return <LoadingScreen />
  }

  if (status === "unauthenticated") {
    return null // Will redirect
  }

  if (error) {
    return (
      <div className="min-h-screen bg-theme-primary flex items-center justify-center p-4">
        <div className="text-center">
          <div className="text-6xl mb-4">📋</div>
          <h1 className="text-2xl font-bold text-theme-primary mb-2">{t('errorPages.listUnavailableTitle')}</h1>
          <p className="text-theme-muted mb-6">{t(error)}</p>
          <button
            onClick={() => router.push('/')}
            className="bg-brand hover:bg-brand-hover text-brand-foreground px-6 py-2 rounded-lg"
          >
            {t('errorPages.goToDashboard')}
          </button>
        </div>
      </div>
    )
  }

  // Pass both listId and taskId to the main app
  return (
    <MessagesLinkContext.Provider value={searchParams?.get(MESSAGES_PARAM) === '1' ? listId : null}>
      <AuthenticatedApp
        initialSelectedListId={listId}
        initialSelectedTaskId={taskId || undefined}
        listMetadata={listData}
      />
    </MessagesLinkContext.Provider>
  )
}
