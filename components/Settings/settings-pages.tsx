"use client"

import React, { Suspense, lazy } from "react"
import { LoadingScreen } from "@/components/loading-screen"
import { loadWhenOnline } from "@/lib/load-when-online"

const AccountSettings = lazy(() => loadWhenOnline(() => import("./AccountSettings")))
const AppearanceSettings = lazy(() => loadWhenOnline(() => import("./AppearanceSettings")))
const RemindersSettings = lazy(() => loadWhenOnline(() => import("./RemindersSettings")))
const AgentsAndConnectionsSettings = lazy(() => loadWhenOnline(() => import("./AgentsAndConnectionsSettings")))
const ContactsSettings = lazy(() => loadWhenOnline(() => import("./ContactsSettings")))
const ImportSettings = lazy(() => loadWhenOnline(() => import("./ImportSettings")))
const ProjectsSettings = lazy(() => loadWhenOnline(() => import("./ProjectsSettings")))
const DebugSettings = lazy(() => loadWhenOnline(() => import("./DebugSettings")))
const TasksSettings = lazy(() => loadWhenOnline(() => import("./TasksSettings")))
const ApiTestingSettings = lazy(() => loadWhenOnline(() => import("./ApiTestingSettings")))
const GithubSetupSettings = lazy(() => loadWhenOnline(() => import("./GithubSetupSettings")))
const HelpPage = lazy(() => loadWhenOnline(() => import("./HelpPage")))
const PrivacyPage = lazy(() => loadWhenOnline(() => import("./PrivacyPage")))
const TermsPage = lazy(() => loadWhenOnline(() => import("./TermsPage")))

export const SETTINGS_PAGE_TITLES: Record<string, string> = {
  'account': 'Account & Access',
  'appearance': 'Appearance',
  'reminders': 'Reminders & Notifications',
  'agents-connections': 'Agents & Connections',
  // Retired names; in-app navigation that still says one of them lands on the merged page (ADEV-413).
  'agents': 'Agents & Connections',
  'connections': 'Agents & Connections',
  'api-access': 'Agents & Connections',
  'contacts': 'Contacts',
  'import': 'Import tasks',
  'projects': 'Projects',
  'debug': 'Debug',
  'tasks': 'Task Settings',
  'api-testing': 'API Testing',
  'agents/github-setup': 'GitHub Setup',
  'help': 'Help & Support',
  'privacy': 'Privacy Policy',
  'terms': 'Terms of Service',
}

export type SettingsPageKey = keyof typeof SETTINGS_PAGE_TITLES

interface SettingsPageProps {
  onNavigate: (page: string) => void
}

export function renderSettingsPage(page: string, props: SettingsPageProps): React.ReactNode {
  switch (page) {
    case "account": return <AccountSettings {...props} />
    case "appearance": return <AppearanceSettings {...props} />
    case "reminders": return <RemindersSettings {...props} />
    case "agents-connections":
    case "agents":
    case "connections":
    case "api-access": return <AgentsAndConnectionsSettings {...props} />
    case "contacts": return <ContactsSettings {...props} />
    case "import": return <ImportSettings {...props} />
    case "projects": return <ProjectsSettings {...props} />
    case "debug": return <DebugSettings {...props} />
    case "tasks": return <TasksSettings {...props} />
    case "api-testing": return <ApiTestingSettings {...props} />
    case "agents/github-setup": return <GithubSetupSettings {...props} />
    case "help": return <HelpPage {...props} />
    case "privacy": return <PrivacyPage {...props} />
    case "terms": return <TermsPage {...props} />
    default: return null
  }
}

interface SettingsPageContentProps {
  page: string
  onNavigate: (page: string) => void
  fallback?: React.ReactNode
  notFound?: React.ReactNode
}

export function SettingsPageContent({ page, onNavigate, fallback, notFound }: SettingsPageContentProps) {
  const rendered = renderSettingsPage(page, { onNavigate })
  return (
    <Suspense fallback={fallback ?? <LoadingScreen />}>
      {rendered ?? notFound ?? null}
    </Suspense>
  )
}
