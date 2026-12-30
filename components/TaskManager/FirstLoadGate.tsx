"use client"

import React from "react"
import { Button } from "@/components/ui/button"
import { AstridEmptyState } from "@/components/ui/astrid-empty-state"
import type { Surface } from "@/hooks/use-first-load"
import { useTranslations } from "@/lib/i18n/client"

/**
 * What a surface with no tasks draws until its read has succeeded (ADEV-1328): loading, then, if it
 * failed, that the tasks couldn't be loaded, with Retry. After that, its children. `surface` is what
 * `useSurfaceState` answered (ADEV-1472).
 * A board draws it alone, in place of its columns, while it has no cards to show (ADEV-1332).
 */
export function FirstLoadGate({ surface, children }: { surface: Surface; children?: React.ReactNode }) {
  const { t } = useTranslations()
  if (surface.state === "loading") {
    return (
      <div role="status" aria-label={t("messages.loading")} className="flex w-full items-center justify-center py-12">
        {/* The text's ink: the border colour is the page's own on the default theme, so it cannot be seen there. */}
        <div className="h-6 w-6 animate-spin rounded-full border-2 theme-text-primary border-current border-t-transparent" />
      </div>
    )
  }
  if (surface.state !== "failed") return <>{children}</>
  return (
    <AstridEmptyState
      messageKey="emptyState.loadFailed"
      action={<Button type="button" size="sm" variant="outline" onClick={surface.retry}>{t("actions.retry")}</Button>}
    />
  )
}
