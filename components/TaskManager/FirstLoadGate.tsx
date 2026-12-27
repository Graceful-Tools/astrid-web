"use client"

import React from "react"
import { Button } from "@/components/ui/button"
import { AstridEmptyState } from "@/components/ui/astrid-empty-state"
import { setFirstLoad, useFirstLoad } from "@/hooks/use-first-load"
import { useTranslations } from "@/lib/i18n/client"

/**
 * What an empty list or project draws until the first load has succeeded (ADEV-1328): loading,
 * then, if it failed, that the tasks couldn't be loaded, with Retry. After that, its children.
 * `listId` is a list whose tasks come by their own read: that read answers, not the account's (ADEV-1330).
 * A board draws it alone, in place of its columns, while it has no cards to show (ADEV-1332).
 */
export function FirstLoadGate({ listId, children }: { listId?: string | null; children?: React.ReactNode }) {
  const { phase, retry } = useFirstLoad(listId)
  const tryAgain = () => {
    setFirstLoad("loading", retry, listId ?? "")
    retry()
  }
  const { t } = useTranslations()
  if (phase === "ready") return <>{children}</>
  if (phase === "loading") {
    return (
      <div role="status" aria-label={t("messages.loading")} className="flex w-full items-center justify-center py-12">
        {/* The text's ink: the border colour is the page's own on the default theme, so it cannot be seen there. */}
        <div className="h-6 w-6 animate-spin rounded-full border-2 theme-text-primary border-current border-t-transparent" />
      </div>
    )
  }
  return (
    <AstridEmptyState
      messageKey="emptyState.loadFailed"
      action={<Button type="button" size="sm" variant="outline" onClick={tryAgain}>{t("actions.retry")}</Button>}
    />
  )
}
