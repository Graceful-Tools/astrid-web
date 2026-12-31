"use client"

import type React from "react"
import { SessionProvider } from "next-auth/react"
import { ThemeProvider } from "@/contexts/theme-context"
import { BRAND } from "@/lib/brand/config"
import { SettingsProvider } from "@/contexts/settings-context"
// SSEProvider removed - now using centralized SSE Manager
import { PWAInstallPrompt } from "@/components/pwa-install-prompt"
import { SmartAppBanner } from "@/components/smart-app-banner"
// Stays eager so it hears an `offline` that fires before any deferred chunk arrives; it
// loads the offline queue itself, on demand (AWTD-1604).
import { PWAStatus } from "@/components/pwa-status"
import { FeatureFlagProvider } from "@/contexts/feature-flag-context"
import { EditingSessionProvider } from "@/hooks/use-editing-session"
import { LocaleSync } from "@/components/locale-sync"
import dynamic from "next/dynamic"
import { loadWhenOnline } from "@/lib/load-when-online"

// Each waits for the connection, so going offline before its code arrives never takes the page
// down (ADEV-1603).
// Loaded after hydration, so the Waiting prompt costs no first-load JS (AWTD-1593).
const WaitingPromptHost = dynamic(() => loadWhenOnline(() => import("@/components/WaitingPromptHost")).then(m => m.WaitingPromptHost), { ssr: false })

// Background work that draws nothing on first paint, loaded after hydration (AWTD-1604).
// Each statically imported the offline database (Dexie), the cache and sync managers, the
// SSE manager and pino into EVERY page's first load. All of it already ran in effects, i.e.
// after mount; now it runs once its chunk arrives, a moment later.
// - Offline sync: nothing reads OfflineContext (useOffline has no consumers), so it no
//   longer needs to wrap the tree; it is mounted beside it.
const OfflineProvider = dynamic(() => loadWhenOnline(() => import("@/components/offline-provider")).then(m => m.OfflineProvider), { ssr: false })
// - Coding-workflow SSE listener: was a pass-through provider around the tree.
const CodingWorkflowListener = dynamic(() => loadWhenOnline(() => import("@/components/coding-workflow-provider")).then(m => m.CodingWorkflowListener), { ssr: false })
// - The toast viewport: empty until something calls toast(). A toast raised before it loads
//   is not lost: hooks/use-toast.ts keeps it in its module store, which useToast() starts from.
const Toaster = dynamic(() => loadWhenOnline(() => import("@/components/ui/toaster")).then(m => m.Toaster), { ssr: false })
// - Service-worker registration: draws nothing and only acts in an effect (ADEV-304 freed the
//   first-load bytes the permissions gate needed this way).
const PWARegistration = dynamic(() => loadWhenOnline(() => import("@/components/pwa-registration")).then(m => m.PWARegistration), { ssr: false })
// - The Core Web Vitals reporter, and with it Next's copy of `web-vitals` (ADEV-1496). Its
//   observers ask for buffered entries, so a paint before this chunk arrives is still reported.
const WebVitalsReporter = dynamic(() => loadWhenOnline(() => import("@/components/web-vitals-reporter")).then(m => m.WebVitalsReporter), { ssr: false })

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      {/* Core Web Vitals (AWTD-904). Inside SessionProvider because it labels
          each sample anonymous vs signed-in, and at this level rather than on
          individual routes so it covers the task list and the marketing pages
          alike — the same reach <SpeedInsights /> has in the root layout. */}
      <WebVitalsReporter />
      {/* The signed-in user's language, for notifications and emails (AWTD-1592). */}
      <LocaleSync />
      <FeatureFlagProvider>
        <ThemeProvider defaultTheme={BRAND.defaultTheme}>
          <SettingsProvider>
            <OfflineProvider>{null}</OfflineProvider>
            <CodingWorkflowListener />
            {/* One editing session for the whole app (task 7b60c7c5): opening
                any editor commits and closes the active one, wherever it lives. */}
            <EditingSessionProvider>
              <SmartAppBanner />
              <PWARegistration />
              <PWAStatus />
              {children}
              <Toaster />
              {/* The one Waiting prompt: "waiting until… / waiting on…" (lib/waiting-prompt.ts). */}
              <WaitingPromptHost />
              <PWAInstallPrompt />
            </EditingSessionProvider>
          </SettingsProvider>
        </ThemeProvider>
      </FeatureFlagProvider>
    </SessionProvider>
  )
}
