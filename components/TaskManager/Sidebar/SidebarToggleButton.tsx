"use client"

import { HEADER_ICON } from "@/components/ui/header-icons"
import { PanelIcon } from "@/components/ui/panel-icon"
import { Button } from "@/components/ui/button"
import { useTranslations } from "@/lib/i18n/client"

interface PaneToggleButtonProps {
  collapsed: boolean
  onToggle: () => void
}

function PaneToggleButton({ collapsed, onToggle, label, side }: PaneToggleButtonProps & { label: string; side: "left" | "right" }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onToggle}
      className="theme-text-muted hover:theme-text-primary header-control p-0 shrink-0"
      aria-label={label}
      title={label}
      aria-expanded={!collapsed}
    >
      <PanelIcon side={side} className={HEADER_ICON} />
    </Button>
  )
}

/** The desktop sidebar's open/close icon, as on Mac (AWTD-1163). */
export function SidebarToggleButton({ collapsed, onToggle }: PaneToggleButtonProps) {
  const { t } = useTranslations()
  return (
    <PaneToggleButton
      collapsed={collapsed}
      onToggle={onToggle}
      label={collapsed ? t("navigation.showSidebar") : t("navigation.hideSidebar")}
      side="left"
    />
  )
}

/** Its mirror image on the right, for the messages pane (AWTD-1178). */
export function ChatPaneToggleButton({ collapsed, onToggle }: PaneToggleButtonProps) {
  const { t } = useTranslations()
  return (
    <PaneToggleButton
      collapsed={collapsed}
      onToggle={onToggle}
      label={collapsed ? t("navigation.showMessages") : t("navigation.hideMessages")}
      side="right"
    />
  )
}
