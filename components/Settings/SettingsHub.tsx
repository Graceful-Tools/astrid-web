"use client"

import { useState } from "react"
import { useTranslations } from "@/lib/i18n/client"
import { useToast } from "@/hooks/use-toast"
import { useProjectMode } from "@/hooks/use-project-mode"
import { signOut } from "next-auth/react"
import {
  User,
  Bell,
  Brain,
  Bug,
  Palette,
  ChevronRight,
  Users,
  FolderKanban,
  FileUp,
  HelpCircle,
  RefreshCw
} from "lucide-react"

interface SettingsHubProps {
  onNavigate: (page: string) => void
}

type HubRow = {
  icon: typeof User
  title: string
  description?: string
  page: string
  color: string
}

export default function SettingsHub({ onNavigate }: SettingsHubProps) {
  const { t } = useTranslations()
  const { toast } = useToast()
  const projectMode = useProjectMode()
  const [refreshingData, setRefreshingData] = useState(false)
  const [isSigningOut, setIsSigningOut] = useState(false)

  const handleRefreshData = async () => {
    setRefreshingData(true)
    try {
      await fetch("/api/cache/clear", { method: "POST", headers: { "Content-Type": "application/json" } })
      toast({ title: t("messages.success"), description: t("messages.dataRefreshed"), duration: 3000 })
      setTimeout(() => window.location.reload(), 1500)
    } catch {
      toast({ title: t("messages.cacheCleared"), description: t("messages.dataRefreshed"), duration: 3000 })
      setTimeout(() => window.location.reload(), 1500)
    } finally {
      setRefreshingData(false)
    }
  }

  const handleSignOut = async () => {
    try {
      setIsSigningOut(true)
      await signOut({ callbackUrl: "/auth/signin" })
    } catch (error) {
      console.error("Error signing out:", error)
    } finally {
      setIsSigningOut(false)
    }
  }

  // One rounded card per section, as the apps draw Settings (ADEV-1134). Only the
  // profile row carries a second line. The page title is the header's, never repeated here.
  const sections: { key: string; title?: string; rows: HubRow[] }[] = [
    {
      key: "profile",
      rows: [{
        icon: User,
        title: t("settingsPages.accountAccess.title"),
        description: t("settingsPages.accountAccess.description"),
        page: "account",
        color: "text-brand"
      }]
    },
    {
      key: "features",
      title: t("settingsPages.hub.sectionFeatures"),
      rows: [
        { icon: Bell, title: t("settingsPages.remindersNotifications.title"), page: "reminders", color: "text-category-orange" },
        ...(projectMode
          ? [{ icon: FolderKanban, title: t("projectMode.projectsHeading"), page: "projects", color: "text-brand" }]
          : []),
        { icon: FileUp, title: t("settingsPages.importTasks.title"), page: "import", color: "text-category-blue" }
      ]
    },
    {
      key: "exploratory",
      title: t("settingsPages.hub.sectionExploratory"),
      rows: [
        { icon: Brain, title: t("settingsPages.agentsConnections.title"), page: "agents-connections", color: "text-agent" }
      ]
    },
    {
      key: "preferences",
      title: t("settingsPages.hub.sectionPreferences"),
      rows: [
        { icon: Palette, title: t("settingsPages.appearance.title"), page: "appearance", color: "text-category-pink" },
        { icon: Users, title: t("settingsPages.contacts.title"), page: "contacts", color: "text-category-teal" }
      ]
    },
    {
      key: "support",
      title: t("settingsPages.hub.sectionSupport"),
      rows: [
        { icon: HelpCircle, title: t("settingsPages.pageTitles.help"), page: "help", color: "text-info" },
        { icon: Bug, title: t("settingsPages.debug.title"), page: "debug", color: "text-category-green" },
        { icon: RefreshCw, title: t("userMenu.refreshData"), page: "_refresh", color: "text-category-green" }
      ]
    }
  ]

  const handleRow = (page: string) => {
    if (page === "_refresh") {
      if (!refreshingData) handleRefreshData()
    } else {
      onNavigate(page)
    }
  }

  return (
    <div className="w-full p-2 sm:p-4 space-y-4" data-settings-hub>
      {sections.map((section) => (
        <section key={section.key} data-settings-section={section.key}>
          {section.title && (
            <h2 className="px-4 pb-1 text-xs font-medium uppercase theme-text-muted">{section.title}</h2>
          )}
          <div className="theme-bg-secondary theme-border border rounded-xl overflow-hidden">
            {section.rows.map((row, index) => {
              const IconComponent = row.icon
              return (
                <button
                  key={row.page}
                  type="button"
                  data-settings-page={row.page}
                  className={`flex w-full items-center gap-3 px-4 py-3 text-left min-h-hit-target ${index > 0 ? "border-t theme-border" : ""}`}
                  onClick={() => handleRow(row.page)}
                >
                  <span className="w-6 flex justify-center shrink-0">
                    <IconComponent className={`w-5 h-5 ${row.color}`} />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block theme-text-primary">{row.title}</span>
                    {row.description && (
                      <span className="block text-xs theme-text-muted">{row.description}</span>
                    )}
                  </span>
                  <ChevronRight className="w-4 h-4 theme-text-muted shrink-0" />
                </button>
              )
            })}
          </div>
        </section>
      ))}

      <button
        type="button"
        data-settings-page="_signout"
        disabled={isSigningOut}
        className="theme-bg-secondary theme-border border rounded-xl w-full px-4 py-3 text-center text-danger min-h-hit-target"
        onClick={handleSignOut}
      >
        {t("userMenu.signOut")}
      </button>
    </div>
  )
}
