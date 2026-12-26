"use client"

import { HEADER_ICON } from "@/components/ui/header-icons"
import React, { useRef } from "react"
import { Maximize2, ChevronLeft } from "lucide-react"
import { usePanelArrowPosition } from "@/hooks/usePanelArrowPosition"
import { useTranslations } from "@/lib/i18n/client"
import { SettingsPageContent } from "./settings-pages"

interface SettingsDetailPanelProps {
  page: string
  onNavigate: (page: string) => void
  onClose: () => void
  /** Full-screen phone overlay: it covers the header, so it carries its own way back (ADEV-1178). */
  mobile?: boolean
}

export default function SettingsDetailPanel({ page, onNavigate, onClose, mobile }: SettingsDetailPanelProps) {
  const { t } = useTranslations()
  const panelRef = useRef<HTMLDivElement>(null)
  const arrowTop = usePanelArrowPosition({
    sourceSelector: `[data-settings-page="${page}"]`,
    getPanelElement: () => panelRef.current,
  })

  return (
    <>
      <div
        className="task-panel-arrow theme-panel-arrow"
        style={{ top: `${arrowTop}px` }}
      ></div>
      <div ref={panelRef} className="w-full theme-panel flex flex-col h-full relative" data-task-detail-panel>
        <div className={`flex items-center ${mobile ? 'justify-start' : 'justify-end'} px-3 pt-2 shrink-0`}>
          {mobile ? (
            <button
              onClick={onClose}
              className="p-2 rounded-lg theme-text-muted hover:theme-text-primary min-w-hit-target min-h-hit-target flex items-center justify-center"
              aria-label={t("actions.back")}
            >
              <ChevronLeft className={HEADER_ICON} />
            </button>
          ) : (
            <button
              onClick={() => window.open(`/settings/fullpage/${page}`, '_blank')}
              className="p-1.5 rounded-lg theme-text-muted hover:theme-text-primary hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              title={t("settingsPages.openInNewTab")}
            >
              <Maximize2 className="w-5 h-5" />
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto scrollbar-hide">
          <SettingsPageContent page={page} onNavigate={onNavigate} />
        </div>
      </div>
    </>
  )
}
