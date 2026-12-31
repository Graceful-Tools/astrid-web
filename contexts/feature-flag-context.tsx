'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import dynamic from 'next/dynamic'
import { featureRefreshPolicy, FEATURE_CACHE_TTL_MS } from '@/lib/feature-flag-lifecycle'
import type { FeatureKey } from '@/lib/feature-flags'
import { loadWhenOnline } from '@/lib/load-when-online'

/** The `messages_service` pair is the deployment's setting, not a flag anyone is granted (ADEV-1377). */
type ClientFeatureKey = FeatureKey | 'messages_service' | 'messages_service_login'
type EffectiveFeatures = Record<ClientFeatureKey, boolean>
type Cache = { version: number; features: EffectiveFeatures; updatedAt: number; etag?: string }
// Every key defaults to false except public_lists, which is on until an admin turns it off (ADEV-884), so a client that has not yet loaded flags draws
// no gated UI. Record<FeatureKey, boolean> makes adding a key to FEATURE_KEYS a
// compile error here rather than a silently-missing default.
const DEFAULTS: EffectiveFeatures = { google_tasks: false, project_mode: false, task_cost: false, goal_signals: false, public_lists: true, instant_updates: false, messages_own_computer: false, project_members: false, messages_service: false, messages_service_login: false }
// isReady is false until the first refresh settles (or none is due), so a caller can tell "off" from "not loaded yet" (ADEV-1084).
interface FeatureFlagContextValue { isEnabled: (key: ClientFeatureKey) => boolean; isReady: boolean }
const FeatureFlagContext = createContext<FeatureFlagContextValue>({ isEnabled: (key: ClientFeatureKey) => DEFAULTS[key], isReady: true })
// The SSE subscription, loaded after hydration so the SSE manager is not first-load JS (AWTD-1604).
// Mounted only while signed in, exactly when the subscription used to be enabled.
const FeatureFlagSSEListener = dynamic(() => loadWhenOnline(() => import('./feature-flag-sse-listener')).then(m => m.FeatureFlagSSEListener), { ssr: false })

function idle(callback: () => void): () => void {
  if ('requestIdleCallback' in window) {
    const id = window.requestIdleCallback(callback, { timeout: 3000 })
    return () => window.cancelIdleCallback(id)
  }
  const id = globalThis.setTimeout(callback, 1)
  return () => globalThis.clearTimeout(id)
}

export function FeatureFlagProvider({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession()
  const userId = session?.user?.id
  const [features, setFeatures] = useState<EffectiveFeatures>(DEFAULTS)
  const [isReady, setIsReady] = useState(false)
  const cacheRef = useRef<Cache | null>(null)
  const inFlight = useRef<Promise<void> | null>(null)
  const refreshEligible = useRef(false)

  const refresh = useCallback((force = false) => {
    if (!userId || !refreshEligible.current || inFlight.current) return inFlight.current ?? Promise.resolve()
    if (!force && cacheRef.current && Date.now() - cacheRef.current.updatedAt < FEATURE_CACHE_TTL_MS) return Promise.resolve()
    inFlight.current = fetch('/api/v1/features', {
      credentials: 'include',
      headers: cacheRef.current?.etag ? { 'If-None-Match': cacheRef.current.etag } : {},
    }).then(async response => {
      if (response.status === 304 && cacheRef.current) {
        cacheRef.current = { ...cacheRef.current, updatedAt: Date.now() }
      } else if (response.ok) {
        const body = await response.json()
        const next: Cache = {
          version: body.version,
          features: { ...DEFAULTS, ...body.features },
          updatedAt: Date.now(),
          etag: response.headers.get('etag') ?? undefined,
        }
        cacheRef.current = next
        setFeatures(next.features)
        localStorage.setItem(`astrid.featureFlags.${userId}`, JSON.stringify(next))
      }
    }).catch(() => {}).finally(() => { inFlight.current = null })
    return inFlight.current
  }, [userId])

  useEffect(() => {
    if (!userId) { setFeatures(DEFAULTS); cacheRef.current = null; refreshEligible.current = false; return }
    setIsReady(false)
    const cacheKey = `astrid.featureFlags.${userId}`
    const launchKey = 'astrid.featureFlags.launchCount'
    let cached: Cache | null = null
    try { cached = JSON.parse(localStorage.getItem(cacheKey) ?? 'null') } catch { cached = null }
    cacheRef.current = cached
    setFeatures(cached?.features ?? DEFAULTS)
    const launchCount = Number(localStorage.getItem(launchKey) ?? '0')
    const policy = featureRefreshPolicy({ launchCount, cacheUpdatedAt: cached?.updatedAt ?? null, now: Date.now() })
    refreshEligible.current = launchCount > 0 || cached === null
    localStorage.setItem(launchKey, String(policy.nextLaunchCount))
    if (policy.shouldFetch) return idle(() => { void refresh().finally(() => setIsReady(true)) })
    setIsReady(true)
  }, [userId, refresh])

  // Signed out is a final answer; a session still loading is not (ADEV-1084).
  useEffect(() => { if (!userId && status !== 'loading') setIsReady(true) }, [userId, status])

  useEffect(() => {
    const visible = () => { if (document.visibilityState === 'visible') void refresh() }
    document.addEventListener('visibilitychange', visible)
    return () => document.removeEventListener('visibilitychange', visible)
  }, [refresh])

  const onFlagsVersion = useCallback((version: number) => {
    if (version > (cacheRef.current?.version ?? 0)) void refresh(true)
  }, [refresh])

  const value = useMemo(() => ({ isEnabled: (key: ClientFeatureKey) => features[key] ?? DEFAULTS[key], isReady }), [features, isReady])
  return (
    <FeatureFlagContext.Provider value={value}>
      {userId && <FeatureFlagSSEListener onVersion={onFlagsVersion} />}
      {children}
    </FeatureFlagContext.Provider>
  )
}

export function useFeatureFlags() {
  return useContext(FeatureFlagContext)
}
