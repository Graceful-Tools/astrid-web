import { notFound, redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { Lock } from 'lucide-react'
import { OAuthDeviceSignIn } from '@/components/oauth-device-sign-in'
import { scrollShellClassName } from '@/components/scroll-shell'
import { CAPABILITIES } from '@/lib/brand/capabilities'
import { getDeviceSignInUntil } from '@/lib/oauth/device-authorization'
import { getUnifiedSession } from '@/lib/session-utils'

export const dynamic = 'force-dynamic'

/**
 * Where a person types the short code an app on another device is showing
 * (ADEV-1618). A code in the address is ignored on purpose: a link that filled
 * it in would make approving a stranger's sign-in one tap.
 */
export default async function OAuthDevicePage() {
  if (!CAPABILITIES.integrationMcp) notFound()
  const session = await getUnifiedSession()
  if (!session?.user?.id) {
    redirect(`/auth/signin?callbackUrl=${encodeURIComponent('/oauth/device')}`)
  }

  const t = await getTranslations('oauthDevicePage')
  const enabled = (await getDeviceSignInUntil(session.user.id)) !== null

  return (
    <div className={`${scrollShellClassName} theme-bg-primary`}>
      <div className="theme-header theme-border app-header">
        <div className="flex items-center space-x-2">
          <Lock className="w-5 h-5 theme-text-primary" />
          <span className="font-semibold theme-text-primary">{t('title')}</span>
        </div>
      </div>
      <div className="p-3 sm:p-6">
        <div className="max-w-3xl mx-auto space-y-4">
          <OAuthDeviceSignIn initialState={enabled ? { view: 'enter' } : { view: 'off' }} />
        </div>
      </div>
    </div>
  )
}
