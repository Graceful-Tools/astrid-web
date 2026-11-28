"use client"

import React, { Suspense, lazy } from "react"
import { LoadingScreen } from "@/components/loading-screen"

const AccountSettings = lazy(() => import("./AccountSettings"))
const AppearanceSettings = lazy(() => import("./AppearanceSettings"))
const RemindersSettings = lazy(() => import("./RemindersSettings"))
const AgentsAndConnectionsSettings = lazy(() => import("./AgentsAndConnectionsSettings"))
const ContactsSettings = lazy(() => import("./ContactsSettings"))
const ProjectsSettings = lazy(() => import("./ProjectsSettings"))
const DebugSettings =lazy(() => import("./DebugSettings"))
const TasksSettings = lazy(() => import("./TasksSettings"))
const ApiTestingSettings = lazy(() => import("./ApiTestingSettings"))
const GithubSetupSettings = lazy(() => import("./GithubSetupSettings"))
const HelpPage = lazy(() => import("./HelpPage"))
const PrivacyPage = lazy(() => import("./PrivacyPage"))
const TermsPage = lazy(() => import("./TermsPage"))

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
