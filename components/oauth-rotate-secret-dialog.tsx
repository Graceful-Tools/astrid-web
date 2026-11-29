"use client"

/**
 * Pick how long the old client secret keeps working before it is rotated
 * (ADEV-439): revoke now, 1 hour or 24 hours. Its own file because
 * `oauth-app-manager.tsx` is on the oversized-files ratchet.
 */

import { useState } from 'react'
import { Key } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SECRET_OVERLAP_OPTIONS } from '@/lib/oauth/secret-overlap-options'
import { useTranslations } from '@/lib/i18n/client'

const PREFIX = 'settingsPages.apiAccess.apps.rotate'

/** The Regenerate button and its overlap picker, so the manager holds no state for it. */
export function OAuthRotateSecretButton({ onRotate }: { onRotate: (overlapHours: number) => void | Promise<void> }) {
  const { t } = useTranslations()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Key className="w-4 h-4 mr-2" />
        {t('settingsPages.apiAccess.apps.regenerate')}
      </Button>
      <OAuthRotateSecretDialog
        open={open}
        onOpenChange={setOpen}
        onChoose={hours => {
          setOpen(false)
          return onRotate(hours)
        }}
      />
    </>
  )
}

interface OAuthRotateSecretDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Called with the chosen overlap in hours (0 = revoke the old secret now). */
  onChoose: (overlapHours: number) => void | Promise<void>
}

export function OAuthRotateSecretDialog({ open, onOpenChange, onChoose }: OAuthRotateSecretDialogProps) {
  const { t } = useTranslations()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t(`${PREFIX}.title`)}</DialogTitle>
          <DialogDescription>{t(`${PREFIX}.description`)}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {SECRET_OVERLAP_OPTIONS.map(option => (
            <Button
              key={option.key}
              variant={option.key === 'day' ? 'default' : 'outline'}
              data-overlap-hours={option.hours}
              onClick={() => onChoose(option.hours)}
            >
              {t(`${PREFIX}.${option.key}`)}
            </Button>
          ))}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('settingsPages.connections.cancel')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
