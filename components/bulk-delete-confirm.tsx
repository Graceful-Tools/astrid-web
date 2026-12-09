"use client"

import React from "react"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { countedCopy } from "@/lib/bulk-selection-actions"
import { useTranslations } from "@/lib/i18n/client"

/**
 * Delete with several tasks selected asks once, with the count (ADEV-705). Loaded when it is
 * first asked, so the first load carries none of it.
 */
export default function BulkDeleteConfirm({ count, onCancel, onConfirm }: { count: number; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useTranslations()
  return (
    <ConfirmDialog
      open
      detail={countedCopy(t, "tasks.bulk.deleteConfirm", count)}
      confirmLabel={t("common.delete")}
      testId="bulk-delete-confirm"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}
