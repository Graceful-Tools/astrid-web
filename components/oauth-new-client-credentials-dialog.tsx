"use client"

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Copy, Check, FlaskConical } from 'lucide-react'
import { clientCredentialsCurl } from '@/lib/oauth/oauth-client-presets'
import { useTranslations } from '@/lib/i18n/client'

interface NewClientCredentials {
  clientId: string
  clientSecret: string
}

interface Props {
  credentials: NewClientCredentials
  copiedField: string | null
  onCopy: (text: string, field: string) => void
  /** Exchanges the credentials for a token and opens the API tester; true on success. */
  onTest: (credentials: NewClientCredentials) => Promise<boolean>
  onClose: () => void
}

/** Shown once after a client is created or its secret regenerated: the credentials and how to exchange them (ADEV-401). */
export function OAuthNewClientCredentialsDialog({ credentials, copiedField, onCopy, onTest, onClose }: Props) {
  const { t } = useTranslations()
  const [obtainingToken, setObtainingToken] = useState(false)
  const curl = clientCredentialsCurl(window.location.origin, credentials.clientId)

  const testNow = async () => {
    setObtainingToken(true)
    try {
      if (await onTest(credentials)) onClose()
    } finally {
      setObtainingToken(false)
    }
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('settingsPages.apiAccess.apps.createdTitle')}</DialogTitle>
          <DialogDescription>
            {t('settingsPages.apiAccess.apps.saveCredentialsNow')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <Label>{t('settingsPages.customAgents.credentials.clientId')}</Label>
            <div className="flex items-center space-x-2 mt-1">
              <Input value={credentials.clientId} readOnly className="font-mono text-sm" />
              <Button size="sm" variant="outline" onClick={() => onCopy(credentials.clientId, 'id')}>
                {copiedField === 'id' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              </Button>
            </div>
          </div>

          <div>
            <Label>{t('settingsPages.customAgents.credentials.clientSecret')}</Label>
            <div className="flex items-center space-x-2 mt-1">
              <Input value={credentials.clientSecret} readOnly className="font-mono text-sm" type="password" />
              <Button size="sm" variant="outline" onClick={() => onCopy(credentials.clientSecret, 'secret')}>
                {copiedField === 'secret' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              </Button>
            </div>
            <p className="text-sm text-danger mt-2">
              {t('settingsPages.apiAccess.apps.secretShownOnce')}
            </p>
          </div>

          <div className="space-y-2">
            <Label>{t('settingsPages.apiAccess.apps.useItTitle')}</Label>
            <p className="text-xs theme-text-muted">{t('settingsPages.apiAccess.apps.useItBody')}</p>
            <pre className="text-xs font-mono theme-bg-tertiary rounded p-2 overflow-x-auto">{curl}</pre>
            <Button size="sm" variant="outline" onClick={() => onCopy(curl, 'curl')}>
              {copiedField === 'curl' ? <Check className="w-4 h-4 mr-2" /> : <Copy className="w-4 h-4 mr-2" />}
              {t('settingsPages.apiAccess.apps.copyCurl')}
            </Button>
            <p className="text-xs text-danger">{t('settingsPages.apiAccess.apps.secretNotBearer')}</p>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-4 border-t">
            <Button variant="outline" onClick={onClose}>
              {t('common.close')}
            </Button>
            <Button onClick={testNow} disabled={obtainingToken}>
              {obtainingToken ? (
                t('settingsPages.apiAccess.apps.obtainingToken')
              ) : (
                <>
                  <FlaskConical className="w-4 h-4 mr-2" />
                  {t('settingsPages.apiAccess.apps.testNow')}
                </>
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
