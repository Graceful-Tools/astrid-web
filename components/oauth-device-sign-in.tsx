"use client"

import { useActionState, type ReactNode } from 'react'
import Link from 'next/link'
import { AlertTriangle } from 'lucide-react'
import { submitDeviceSignIn, type DeviceSignInState } from '@/app/[locale]/oauth/device/actions'
import { OAuthConsentDetails } from '@/components/oauth-consent-details'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslations } from '@/lib/i18n/client'

/** The switch's place on Agents & Connections; see DeviceSignInSwitch. */
const SWITCH_HREF = '/settings/agents-connections#short-code-sign-in'

function Notice({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  return (
    <Card className="theme-bg-secondary theme-border">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription className="theme-text-muted">{body}</CardDescription>
      </CardHeader>
      {children && <CardContent>{children}</CardContent>}
    </Card>
  )
}

/** The steps of /oauth/device: type the code, see who is asking, answer (ADEV-1618). */
export function OAuthDeviceSignIn({ initialState }: { initialState: DeviceSignInState }) {
  const { t } = useTranslations()
  const [state, submit, pending] = useActionState(submitDeviceSignIn, initialState)

  if (state.view === 'off') {
    return (
      <Notice title={t('oauthDevicePage.offTitle')} body={t('oauthDevicePage.offBody')}>
        <Button asChild>
          <Link href={SWITCH_HREF}>{t('oauthDevicePage.offLink')}</Link>
        </Button>
      </Notice>
    )
  }
  if (state.view === 'approved' || state.view === 'denied') {
    return (
      <Notice
        title={t(`oauthDevicePage.${state.view}Title`)}
        body={t(`oauthDevicePage.${state.view}Body`, { client: state.clientName })}
      />
    )
  }

  const warning = (
    <p className="flex items-start gap-2 text-sm text-warning">
      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
      <span>{t('oauthDevicePage.warning')}</span>
    </p>
  )

  if (state.view === 'review') {
    const { client } = state.details
    return (
      <>
        <OAuthConsentDetails {...state.details} t={t} />
        <Card className="theme-bg-secondary border-success/40">
          <CardHeader>
            <CardTitle>{t('oauthAuthorizePage.grantTitle')}</CardTitle>
            <CardDescription className="theme-text-muted">
              {t('oauthAuthorizePage.grantDescription', { client: client.name })}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {warning}
            <form action={submit} className="flex flex-col sm:flex-row gap-3">
              <input type="hidden" name="user_code" value={state.userCode} />
              <Button type="submit" name="decision" value="deny" variant="outline" className="flex-1" disabled={pending}>
                {t('oauthAuthorizePage.deny')}
              </Button>
              <Button type="submit" name="decision" value="approve" className="flex-1" disabled={pending}>
                {t('oauthAuthorizePage.approve')}
              </Button>
              {state.agent && (
                <Button type="submit" name="decision" value="approve_agent" className="flex-1" disabled={pending}>
                  {t('oauthAuthorizePage.approveAs', { agent: state.agent })}
                </Button>
              )}
            </form>
            <p className="text-xs theme-text-muted">{t('oauthAuthorizePage.tokenNote')}</p>
          </CardContent>
        </Card>
      </>
    )
  }

  return (
    <Card className="theme-bg-secondary theme-border">
      <CardHeader>
        <CardTitle>{t('oauthDevicePage.title')}</CardTitle>
        <CardDescription className="theme-text-muted">{t('oauthDevicePage.intro')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form action={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="user_code">{t('oauthDevicePage.codeLabel')}</Label>
            <Input
              id="user_code"
              name="user_code"
              required
              maxLength={20}
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={!!state.error}
              aria-describedby={state.error ? 'user_code_error' : undefined}
              className="font-mono uppercase"
            />
            {state.error && (
              <p id="user_code_error" role="alert" className="text-sm text-danger">
                {t(`oauthDevicePage.${state.error}`)}
              </p>
            )}
          </div>
          {warning}
          <Button type="submit" disabled={pending}>{t('oauthDevicePage.continue')}</Button>
        </form>
      </CardContent>
    </Card>
  )
}
