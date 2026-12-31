"use client"

import { useEffect } from "react"
import { Button } from "@/components/ui/button"
import { AlertCircle, RefreshCw, Home } from "lucide-react"
import { logBoundaryError } from '@/lib/log-boundary-error'
import { useTranslations } from '@/lib/i18n/client'

interface ErrorProps {
  error: Error & { digest?: string }
  reset: () => void
}

/**
 * Global error boundary for the app router.
 * Catches errors in route segments and displays a fallback UI.
 */
export default function Error({ error, reset }: ErrorProps) {
  const { t } = useTranslations()
  useEffect(() => {
    // Log error to console in development
    if (process.env.NODE_ENV === "development") {
      logBoundaryError('[locale].error.tsx', error, "Route error:")
    }
  }, [error])

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 p-6">
      <div className="flex flex-col items-center gap-4 text-center">
        <div className="rounded-full bg-destructive/10 p-4">
          <AlertCircle className="h-12 w-12 text-danger" />
        </div>
        <div className="space-y-2">
          <h1 className="text-2xl font-bold">{t('messages.somethingWentWrong')}</h1>
          <p className="max-w-md text-muted-foreground">
            {t('errorPages.errorDescription')}
          </p>
          {process.env.NODE_ENV === "development" && (
            <div className="mt-4 max-w-lg rounded-md bg-muted p-4 text-left">
              <p className="text-xs font-mono text-danger">
                {error.message}
              </p>
              {error.digest && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Error ID: {error.digest}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="flex gap-3">
        <Button variant="outline" onClick={reset} className="gap-2">
          <RefreshCw className="h-4 w-4" />
          {t('errorPages.tryAgain')}
        </Button>
        <Button asChild className="gap-2">
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- this page is in every route's first load, and next/link with it (ADEV-1611) */}
          <a href="/">
            <Home className="h-4 w-4" />
            {t('errorPages.goHome')}
          </a>
        </Button>
      </div>
    </div>
  )
}
