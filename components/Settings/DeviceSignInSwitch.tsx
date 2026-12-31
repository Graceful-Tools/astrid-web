"use client"

import { useEffect, useRef, useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/hooks/use-toast'
import { apiCall, apiGet } from '@/lib/api'
import { useTranslations } from '@/lib/i18n/client'

const ROW_ID = 'short-code-sign-in'

/**
 * May this account approve a sign-in with a short code (ADEV-1618)? Off until
 * turned on, and the server turns it off again an hour later, so the row says
 * until when rather than only "on".
 *
 * `settled`: the rows above have loaded, so the row will stay where it is.
 */
export function DeviceSignInSwitch({ settled = true }: { settled?: boolean }) {
  const { t, locale } = useTranslations()
  const row = useRef<HTMLDivElement>(null)
  const [until, setUntil] = useState<string | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    apiGet('/api/v1/users/me/device-sign-in')
      .then(res => res.json())
      .then(data => {
        setUntil(data.enabledUntil ?? null)
        setReady(true)
      })
      .catch(() => {})
  }, [])

  // The code page links straight here. Not before the rows above have loaded:
  // they would push this one out of view again.
  useEffect(() => {
    if (settled && window.location.hash === `#${ROW_ID}`) row.current?.scrollIntoView?.({ block: 'center' })
  }, [settled])

  // Show it off when the hour is up, not on the next visit.
  useEffect(() => {
    if (!until) return
    const timer = setTimeout(() => setUntil(null), new Date(until).getTime() - Date.now())
    return () => clearTimeout(timer)
  }, [until])

  const change = async (enabled: boolean) => {
    setReady(false)
    try {
      // Not apiPut: offline that queues the change, and this must never turn on later by itself.
      const res = await apiCall('/api/v1/users/me/device-sign-in', {
        method: 'PUT',
        body: JSON.stringify({ enabled }),
      })
      setUntil((await res.json()).enabledUntil ?? null)
    } catch {
      toast.error(t('settingsPages.agentsConnections.deviceSignIn.error'))
    } finally {
      setReady(true)
    }
  }

  return (
    <div
      ref={row}
      id={ROW_ID}
      className="flex items-center justify-between gap-3 rounded-lg border theme-border p-3"
    >
      <div className="min-w-0 space-y-1">
        <div id={`${ROW_ID}-label`} className="text-sm font-medium theme-text-primary">
          {t('settingsPages.agentsConnections.deviceSignIn.title')}
        </div>
        <p className="text-xs theme-text-muted">
          {until
            ? t('settingsPages.agentsConnections.deviceSignIn.onUntil', {
                time: new Date(until).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' }),
              })
            : t('settingsPages.agentsConnections.deviceSignIn.description')}
        </p>
      </div>
      <Switch
        aria-labelledby={`${ROW_ID}-label`}
        checked={until !== null}
        disabled={!ready}
        onCheckedChange={change}
      />
    </div>
  )
}
