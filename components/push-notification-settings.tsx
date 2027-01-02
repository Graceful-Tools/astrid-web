"use client"

import { useTranslations } from '@/lib/i18n/client'
import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertCircle, Smartphone } from 'lucide-react'
import { apiCall, refusalReason } from '@/lib/api'

interface PushNotificationSettingsProps {
  /** The saved account preference. It covers every browser and device. */
  preferenceOn: boolean
  onTurnPreferenceOn: () => Promise<void>
  disabled?: boolean
}

interface SubscriptionStatus {
  isSupported: boolean
  permission: NotificationPermission | 'unsupported'
  subscription: PushSubscription | null
}

const PUSH_SUBSCRIPTIONS_URL = '/api/v1/users/me/push-subscriptions'

/** Public by design. A self-hosted deployment sets its own in NEXT_PUBLIC_VAPID_PUBLIC_KEY. */
const DEFAULT_VAPID_PUBLIC_KEY = 'BHStoaMao0kxQagtfs37EI8E8oj8HmN8HEPcM0QiEuroCpCuxJr9SUwFqX3ft5XShdCwX73Qv-mTj3tRnORVsDQ'

const encodeKey = (subscription: PushSubscription, name: PushEncryptionKeyName) => {
  const key = subscription.getKey(name)
  return key ? btoa(String.fromCharCode(...new Uint8Array(key))) : ''
}

/**
 * The one push switch (ADEV-1732). A push reaches this browser only when the
 * account preference is on AND the browser is registered, so the switch reads
 * on only when both are. Turning it on sets both. Turning it off unregisters
 * this browser alone: the preference also covers the person's other devices.
 */
export function PushNotificationSettings({ preferenceOn, onTurnPreferenceOn, disabled }: PushNotificationSettingsProps) {
  const { t } = useTranslations()
  // Null until the browser has been asked.
  const [status, setStatus] = useState<SubscriptionStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const checkNotificationStatus = async () => {
      const isSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
      if (!isSupported) {
        setStatus({ isSupported: false, permission: 'unsupported', subscription: null })
        return
      }

      const permission = Notification.permission
      let subscription: PushSubscription | null = null
      if (permission === 'granted') {
        try {
          const registration = await navigator.serviceWorker.ready
          subscription = await registration.pushManager.getSubscription()
        } catch (err) {
          console.error('Failed to check subscription:', err)
        }
      }
      setStatus({ isSupported, permission, subscription })
    }

    checkNotificationStatus()
  }, [])

  const isOn = preferenceOn && !!status?.subscription

  /** Run one action with the switch held, showing its failure under it. */
  const run = async (action: () => Promise<void>, fallbackKey: string) => {
    setLoading(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      console.error('Push notification settings:', err)
      setError(refusalReason(err) ?? t(fallbackKey))
    } finally {
      setLoading(false)
    }
  }

  const turnOn = () => run(async () => {
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') {
      setStatus({ isSupported: true, permission, subscription: null })
      // 'denied' has its own instructions below.
      if (permission === 'default') setError(t('reminderSettings.push.errorPermissionDenied'))
      return
    }

    const registration = await navigator.serviceWorker.ready
    const subscription = await registration.pushManager.getSubscription()
      ?? await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || DEFAULT_VAPID_PUBLIC_KEY,
      })

    await apiCall(PUSH_SUBSCRIPTIONS_URL, {
      method: 'POST',
      body: JSON.stringify({
        endpoint: subscription.endpoint,
        keys: { p256dh: encodeKey(subscription, 'p256dh'), auth: encodeKey(subscription, 'auth') },
        userAgent: navigator.userAgent,
      }),
    })

    if (!preferenceOn) await onTurnPreferenceOn()
    setStatus({ isSupported: true, permission, subscription })
  }, 'reminderSettings.push.errorEnable')

  const turnOff = () => run(async () => {
    const subscription = status?.subscription
    if (!subscription) return
    await subscription.unsubscribe()
    setStatus(prev => prev && { ...prev, subscription: null })

    // The browser is already unregistered, so nothing arrives even if this fails.
    await apiCall(`${PUSH_SUBSCRIPTIONS_URL}?endpoint=${encodeURIComponent(subscription.endpoint)}`, { method: 'DELETE' })
      .catch(err => console.error('Failed to deactivate subscription on server:', err))
  }, 'reminderSettings.push.errorDisable')

  const sendTest = () => run(async () => {
    const response = await apiCall('/api/debug/test-notifications', {
      method: 'POST',
      body: JSON.stringify({ type: 'push_notification' }),
    })
    const data = await response.json()
    if (!data.success) throw new Error(data.message || data.error)
  }, 'reminderSettings.push.errorSendTest')

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="space-y-1">
          <Label htmlFor="push-notifications" className="theme-text-secondary flex items-center space-x-2">
            <Smartphone className="w-4 h-4" />
            <span>{t('reminderSettings.pushNotifications')}</span>
          </Label>
          <p className="text-sm theme-text-muted">{t('reminderSettings.pushDescription')}</p>
        </div>
        <Switch
          id="push-notifications"
          checked={isOn}
          onCheckedChange={(checked) => (checked ? turnOn() : turnOff())}
          disabled={disabled || loading || !status?.isSupported || status.permission === 'denied'}
        />
      </div>

      {error && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {status?.permission === 'denied' && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t('reminderSettings.push.blockedIntro')}
            <br />• <strong>Chrome/Edge:</strong> {t('reminderSettings.push.blockedChrome')}
            <br />• <strong>Firefox:</strong> {t('reminderSettings.push.blockedFirefox')}
            <br />• <strong>Safari:</strong> {t('reminderSettings.push.blockedSafari')}
          </AlertDescription>
        </Alert>
      )}

      {/* Safari on iPhone and iPad supports push only once the app is on the Home Screen. */}
      {status && !status.isSupported && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t('reminderSettings.push.errorNotSupported')}
            <br />• <strong>{t('reminderSettings.push.installMobileLabel')}</strong> {t('reminderSettings.push.installMobile')}
          </AlertDescription>
        </Alert>
      )}

      {isOn && (
        <Button variant="outline" size="sm" onClick={sendTest} disabled={disabled || loading} className="w-full text-xs">
          {t('reminderSettings.push.sendTest')}
        </Button>
      )}
    </div>
  )
}
