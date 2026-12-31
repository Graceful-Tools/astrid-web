/**
 * Who is asking, as whom, and for what: the part of an OAuth consent screen that
 * must read the same however the person got there. Shown by the browser sign-in
 * (/oauth/authorize, on the server) and the short-code one (/oauth/device, in the
 * browser, ADEV-1618), so it takes its translator instead of picking one.
 */

import { CheckCircle, Shield } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { formatScopeString, localizedScopeDescription } from '@/lib/oauth/oauth-scopes'

export interface ConsentDetails {
  client: {
    name: string
    description: string | null
    owner: { name: string | null; email: string | null } | null
  }
  scopes: string[]
  /** The signed-in person's email or name. */
  account: string | null
}

interface OAuthConsentDetailsProps extends ConsentDetails {
  /** Resolves a full key, and returns the key itself when there is no message. */
  t: (key: string, values?: Record<string, string>) => string
}

export function OAuthConsentDetails({ client, scopes, account, t }: OAuthConsentDetailsProps) {
  return (
    <>
      <Card className="theme-bg-secondary theme-border">
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <span>{client.name}</span>
            <Badge variant="secondary" className="text-xs">{t('oauthAuthorizePage.oauthApp')}</Badge>
          </CardTitle>
          <CardDescription className="theme-text-muted">
            {client.description || t('oauthAuthorizePage.defaultDescription')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="text-sm">
            <div className="font-medium theme-text-primary">{t('oauthAuthorizePage.requestingAs')}</div>
            <div className="text-sm theme-text-muted">
              {account || t('oauthAuthorizePage.yourAccount')}
            </div>
          </div>
          <div className="text-xs theme-text-muted">
            {client.owner
              ? t('oauthAuthorizePage.developedBy', {
                  owner: client.owner.email || client.owner.name || t('oauthAuthorizePage.brandUser'),
                })
              : t('oauthAuthorizePage.dynamicallyRegistered')}
          </div>
        </CardContent>
      </Card>

      <Card className="theme-bg-secondary theme-border">
        <CardHeader>
          <CardTitle className="flex items-center space-x-2">
            <Shield className="w-5 h-5 text-brand" />
            <span>{t('oauthAuthorizePage.permissionsTitle')}</span>
          </CardTitle>
          <CardDescription className="theme-text-muted">
            {t('oauthAuthorizePage.permissionsIntro')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <ul className="space-y-2">
            {scopes.map(scope => (
              <li key={scope} className="flex items-start space-x-3">
                <CheckCircle className="w-4 h-4 text-success mt-0.5 shrink-0" />
                <div>
                  <code className="text-xs theme-bg-tertiary px-2 py-0.5 rounded">{scope}</code>
                  <div className="text-sm theme-text-muted">{localizedScopeDescription(scope, t)}</div>
                </div>
              </li>
            ))}
          </ul>
          <div className="text-xs theme-text-muted">
            {t('oauthAuthorizePage.scope')}{' '}
            <code className="theme-bg-tertiary px-1 rounded">{formatScopeString(scopes)}</code>
          </div>
        </CardContent>
      </Card>
    </>
  )
}
