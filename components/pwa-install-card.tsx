'use client'

import { useTranslations } from '@/lib/i18n/client'
import { Button } from '@/components/ui/button'
import { X, Download, Smartphone } from 'lucide-react'

/** The "install the app" card. PWAInstallPrompt loads it once the browser offers an install. */
export function PWAInstallCard({ onInstall, onDismiss }: { onInstall: () => void; onDismiss: () => void }) {
  const { t } = useTranslations()
  return (
    <div className="fixed bottom-4 left-4 right-4 md:left-auto md:right-4 md:max-w-sm bg-theme-surface border border-theme-surface rounded-lg shadow-lg p-4 z-50">
      <div className="flex items-start space-x-3">
        <div className="shrink-0">
          <div className="w-10 h-10 bg-brand rounded-lg flex items-center justify-center">
            <Smartphone className="w-5 h-5 text-white" />
          </div>
        </div>

        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-medium text-theme-primary">
            {t('pwa.installTitle')}
          </h3>
          <p className="text-sm text-theme-muted mt-1">
            {t('pwa.installDescription')}
          </p>

          <div className="flex space-x-2 mt-3">
            <Button
              size="sm"
              onClick={onInstall}
              className="bg-brand hover:bg-brand-hover text-brand-foreground"
            >
              <Download className="w-4 h-4 mr-1" />
              {t('pwa.install')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={onDismiss}
              className="text-theme-muted hover:text-theme-primary"
            >
              {t('pwa.notNow')}
            </Button>
          </div>
        </div>

        <button
          onClick={onDismiss}
          className="shrink-0 text-theme-muted hover:text-theme-primary"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  )
}
